import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { z } from 'zod';
import { HttpError } from './errors.js';
import { fileStamp, messageOf } from './shared/format.js';
import type { Archive } from './shared/types.js';

const NAME = /^[\w-]+\.tar\.gz$/;
const TEMP_PREFIX = '.tmp-';
const BLOCK = 512;
/** Largest manifest or extended header that is read into memory */
const MAX_META_BYTES = 1024 * 1024;

/**
 * Runs the system `tar` (GNU tar) on `archive` and resolves with its stdout. The archive is
 * addressed relative to its folder, because GNU tar reads a colon in the name as a remote host.
 */
export function tar(mode: string, archive: string, args: string[] = []): Promise<string> {
  return new Promise((resolve, reject) => {
    // Names and folders are taken literally, without escape sequences.
    const child = spawn('tar', [mode, path.basename(archive), '--no-unquote', ...args], {
      cwd: path.dirname(archive),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.once('error', reject);
    child.once('close', (code) => (code === 0 ? resolve(stdout) : reject(new Error(`tar: ${stderr.trim() || code}`))));
  });
}

/**
 * Unpacks an archive, or the given members of it, into `target`. Only for archives `validate` accepted.
 * An archive can carry any file mode, also a folder its owner cannot open; whatever was unpacked can
 * afterwards be read, moved and removed by the manager, also when tar failed halfway.
 */
export async function extract(archive: string, target: string, members: string[] = []): Promise<void> {
  try {
    await tar('-xzf', archive, ['--no-same-owner', '--no-same-permissions', '-C', target, ...members]);
  } finally {
    grantOwnerAccess(target);
  }
}

function grantOwnerAccess(dir: string): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    fs.chmodSync(file, fs.statSync(file).mode | (entry.isDirectory() ? 0o700 : 0o600));
    if (entry.isDirectory()) grantOwnerAccess(file);
  }
}

/** Manifest fields describing where an archive comes from. */
export const originFields = {
  instance: z.string(),
  mission: z.string(),
  gameBuild: z.string().nullable(),
  mods: z.array(z.object({ id: z.string(), name: z.string(), title: z.string() })),
};

// --- Reading archives --------------------------------------------------------

type EntryType = 'file' | 'directory' | 'other';

interface TarEntry {
  /** As written in the archive */
  path: string;
  /** `other`: links, devices, fifos and anything else that is not a plain file or folder */
  type: EntryType;
  size: number;
}

/** Reads exact byte counts from a stream of chunks. */
class ByteReader {
  private chunks: Buffer[] = [];
  private length = 0;

  constructor(private readonly source: AsyncIterator<Buffer>) {}

  async read(count: number): Promise<Buffer> {
    await this.fill(count);
    const all = this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks);
    this.chunks = [all.subarray(count)];
    this.length -= count;
    return all.subarray(0, count);
  }

  async skip(count: number): Promise<void> {
    while (count > 0) {
      if (this.length === 0) await this.fill(1);
      const head = this.chunks[0]!;
      if (head.length <= count) {
        this.chunks.shift();
        this.length -= head.length;
        count -= head.length;
      } else {
        this.chunks[0] = head.subarray(count);
        this.length -= count;
        count = 0;
      }
    }
  }

  private async fill(count: number): Promise<void> {
    while (this.length < count) {
      const { value, done } = await this.source.next();
      if (done) throw new Error('the archive ends unexpectedly');
      this.chunks.push(value as Buffer);
      this.length += (value as Buffer).length;
    }
  }
}

const field = (block: Buffer, start: number, length: number) => {
  const bytes = block.subarray(start, start + length);
  const end = bytes.indexOf(0);
  return bytes.subarray(0, end === -1 ? length : end).toString('utf8');
};

function octal(block: Buffer, start: number, length: number): number {
  if (block[start]! & 0x80) throw new Error('entries larger than 8 GB are not supported');
  const value = field(block, start, length).trim();
  if (!/^[0-7]*$/.test(value)) throw new Error('invalid entry header');
  return value ? parseInt(value, 8) : 0;
}

function checksumMatches(block: Buffer): boolean {
  let sum = 0;
  // The checksum field itself counts as spaces.
  for (let index = 0; index < BLOCK; index++) sum += index >= 148 && index < 156 ? 32 : block[index]!;
  return sum === octal(block, 148, 8);
}

/** Records of a pax extended header: "<length> <key>=<value>\n". */
function paxRecords(data: Buffer): Map<string, string> {
  const records = new Map<string, string>();
  for (let at = 0; at < data.length; ) {
    const space = data.indexOf(0x20, at);
    const length = Number(data.toString('utf8', at, space));
    if (space === -1 || !Number.isInteger(length) || length <= 0) throw new Error('invalid extended header');
    const record = data.toString('utf8', space + 1, at + length - 1);
    const equals = record.indexOf('=');
    records.set(record.slice(0, equals), record.slice(equals + 1));
    at += length;
  }
  return records;
}

/**
 * Walks the entries of a `.tar.gz` without unpacking it: ustar, GNU long names and pax headers.
 * `visit` may read the content of a small entry and returns true to stop early.
 */
export async function scanTar(
  file: string,
  visit: (entry: TarEntry, content: () => Promise<Buffer>) => Promise<boolean | void> | boolean | void,
): Promise<void> {
  const input = fs.createReadStream(file);
  const gunzip = createGunzip();
  input.on('error', (error) => gunzip.destroy(error));
  input.pipe(gunzip);
  const reader = new ByteReader(gunzip[Symbol.asyncIterator]());
  let next: { path?: string; size?: number } = {};
  try {
    for (;;) {
      const block = await reader.read(BLOCK);
      if (block.every((byte) => byte === 0)) return;
      if (!checksumMatches(block)) throw new Error('invalid entry header');
      const flag = String.fromCharCode(block[156]!);
      const size = next.size ?? octal(block, 124, 12);
      const padded = Math.ceil(size / BLOCK) * BLOCK;

      // Global headers would rename all later entries for tar; nothing here writes them.
      if (flag === 'g') throw new Error('global extended headers are not supported');
      // Headers that describe the next entry.
      if ('xLK'.includes(flag)) {
        if (size > MAX_META_BYTES) throw new Error('extended header too large');
        const data = (await reader.read(padded)).subarray(0, size);
        if (flag === 'x') {
          const records = paxRecords(data);
          const paxSize = records.get('size');
          next = { path: records.get('path') ?? next.path, size: paxSize === undefined ? next.size : Number(paxSize) };
        } else if (flag === 'L') {
          next.path = data.toString('utf8').replace(/\0+$/, '');
        }
        continue;
      }

      const prefix = block.toString('latin1', 257, 263) === 'ustar\0' ? field(block, 345, 155) : '';
      const name = next.path ?? (prefix ? `${prefix}/${field(block, 0, 100)}` : field(block, 0, 100));
      next = {};
      const type: EntryType = flag === '0' || flag === '\0' ? 'file' : flag === '5' ? 'directory' : 'other';
      let consumed = false;
      const content = async () => {
        if (consumed || size > MAX_META_BYTES) throw new Error(`${name}: too large to read`);
        consumed = true;
        return (await reader.read(padded)).subarray(0, size);
      };
      if (await visit({ path: name, type, size: type === 'directory' ? 0 : size }, content)) return;
      if (!consumed) await reader.skip(padded);
    }
  } finally {
    input.destroy();
    gunzip.destroy();
  }
}

/**
 * The entry path in normal form, or null when it could leave the target folder: absolute paths,
 * `..`, `.` or empty segments and backslashes. A leading `./` and a trailing `/` are dropped.
 */
function cleanPath(raw: string): string | null {
  const relative = raw.replace(/^\.\//, '').replace(/\/$/, '');
  if (!relative || relative.startsWith('/') || /[\\\0]/.test(relative)) return null;
  return relative.split('/').every((segment) => segment && segment !== '.' && segment !== '..') ? relative : null;
}

/** What one kind of archive looks like. */
interface Layout<M> {
  /** File name of the manifest, which must be the first entry */
  manifest: string;
  /** Validates a parsed manifest; throws when it is invalid */
  parse: (value: unknown) => M;
  /** Whether an entry other than the manifest may be in the archive */
  allows: (path: string, type: 'file' | 'directory') => boolean;
  /** Upper limit of all entries together, unpacked */
  maxUnpackedBytes: number;
}

/** Streams an upload to `target`, failing once it grows beyond `maxBytes`. */
export async function receive(source: Readable, target: string, maxBytes: number): Promise<void> {
  let received = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      received += chunk.length;
      done(received > maxBytes ? new HttpError(413, `The file is larger than ${Math.round(maxBytes / 1024 ** 2)} MB`) : null, chunk);
    },
  });
  try {
    await pipeline(source, limit, fs.createWriteStream(target));
  } catch (error) {
    fs.rmSync(target, { force: true });
    throw error;
  }
}


/**
 * A folder of timestamped `.tar.gz` archives of one layout, as the API offers them: listed,
 * downloaded and deleted. World backups and config packages extend it with how their archives are
 * made and used. Manifests are read from the archives and cached by file name and modification time.
 */
export abstract class ArchiveDir<M extends { createdAt: string }> {
  private readonly cache = new Map<string, { mtimeMs: number; manifest: M | null }>();

  constructor(
    private readonly dir: string,
    private readonly layout: Layout<M>,
  ) {
    // Work folders and half-written archives left behind by an interrupted operation.
    if (fs.existsSync(dir)) {
      for (const entry of fs.readdirSync(dir)) {
        if (entry.startsWith(TEMP_PREFIX)) fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
      }
    }
  }

  /** Newest first. */
  async list(): Promise<Archive<M>[]> {
    if (!fs.existsSync(this.dir)) return [];
    const names = fs.readdirSync(this.dir).filter((name) => NAME.test(name));
    for (const name of this.cache.keys()) if (!names.includes(name)) this.cache.delete(name);
    const archives = await Promise.all(
      names.map(async (name): Promise<Archive<M>> => {
        const file = path.join(this.dir, name);
        const stat = fs.statSync(file);
        let cached = this.cache.get(name);
        if (cached?.mtimeMs !== stat.mtimeMs) {
          cached = { mtimeMs: stat.mtimeMs, manifest: await this.readManifest(file) };
          this.cache.set(name, cached);
        }
        return { name, size: stat.size, createdAt: cached.manifest?.createdAt ?? stat.mtime.toISOString(), manifest: cached.manifest };
      }),
    );
    return archives.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.name.localeCompare(a.name));
  }

  fileOf(name: string): string {
    const file = path.join(this.dir, name);
    if (!NAME.test(name) || !fs.existsSync(file)) throw new HttpError(404, 'Archive not found');
    return file;
  }

  remove(name: string): void {
    fs.rmSync(this.fileOf(name));
  }

  /**
   * The one way to add an archive: `write` creates it at the temporary path it is given, next to
   * the archives. It is checked like an upload, so an archive that could not be restored fails
   * now, loudly, rather than when it is needed; only a complete and valid one is renamed to its
   * final name, after the local time and `label`, e.g. `2026-11-30_16-00-21_label.tar.gz`. Until
   * then it is neither listed nor offered for download, and an interrupted write is removed with
   * the next start.
   */
  protected async addArchive(label: string, write: (file: string) => Promise<unknown>): Promise<Archive<M>> {
    fs.mkdirSync(this.dir, { recursive: true });
    const temp = path.join(this.dir, `${TEMP_PREFIX}${randomBytes(6).toString('hex')}.tar.gz`);
    try {
      await write(temp);
      await this.validate(temp).catch((error: unknown) => {
        throw new Error(`The new archive is not valid: ${messageOf(error)}`);
      });
      const file = this.newFile(label);
      fs.renameSync(temp, file);
      return (await this.list()).find((archive) => archive.name === path.basename(file))!;
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }

  private newFile(label: string): string {
    const stamp = fileStamp(new Date());
    const suffix = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const base = `${stamp}${suffix ? `_${suffix}` : ''}`;
    let file = path.join(this.dir, `${base}.tar.gz`);
    for (let count = 2; fs.existsSync(file); count++) file = path.join(this.dir, `${base}-${count}.tar.gz`);
    return file;
  }

  /** A fresh work folder next to the archives, on the same volume as the server. The caller removes it. */
  protected workDir(): string {
    fs.mkdirSync(this.dir, { recursive: true });
    return fs.mkdtempSync(path.join(this.dir, TEMP_PREFIX));
  }

  /**
   * Deletes old archives among those `candidate` selects: the newest `keep` that `counts` accepts
   * stay, and so does every candidate newer than the oldest of them; older candidates are deleted.
   */
  protected async pruneArchives(keep: number, candidate: (archive: Archive<M>) => boolean, counts: (archive: Archive<M>) => boolean = () => true): Promise<void> {
    let counted = 0;
    for (const archive of (await this.list()).filter(candidate)) {
      if (counted >= keep) fs.rmSync(path.join(this.dir, archive.name), { force: true });
      else if (counts(archive)) counted++;
    }
  }

  /**
   * Checks every entry of an archive against the layout before anything is unpacked: only allowed
   * paths, nothing that leaves the folder, no links or special files, within the size limit. The
   * manifest, when present, must be the first entry. Throws with the reason.
   */
  protected async validate(file: string): Promise<{ manifest: M | null; entries: string[] }> {
    let manifest: M | null = null;
    const entries: string[] = [];
    let total = 0;
    await scanTar(file, async (entry, content) => {
      const clean = cleanPath(entry.path);
      if (!clean) throw new Error(`${entry.path}: path not allowed`);
      if (entry.type === 'other') throw new Error(`${clean}: links and special files are not allowed`);
      total += entry.size;
      if (total > this.layout.maxUnpackedBytes) throw new Error('too large unpacked');
      if (clean === this.layout.manifest) {
        if (entries.length > 0 || manifest || entry.type !== 'file') throw new Error(`${clean} must be the first entry`);
        manifest = this.layout.parse(JSON.parse((await content()).toString('utf8')));
        return;
      }
      if (!this.layout.allows(clean, entry.type)) throw new Error(`${clean}: not expected here`);
      entries.push(clean);
    });
    return { manifest, entries };
  }

  /** The manifest of an archive, null when its first entry is no valid one. */
  private async readManifest(file: string): Promise<M | null> {
    let manifest: M | null = null;
    try {
      await scanTar(file, async (entry, content) => {
        if (cleanPath(entry.path) === this.layout.manifest && entry.type === 'file') {
          manifest = this.layout.parse(JSON.parse((await content()).toString('utf8')));
        }
        return true;
      });
    } catch {
      return null;
    }
    return manifest;
  }
}
