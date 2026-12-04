import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import { fileStamp, messageOf } from '../shared/format.js';
import type { Archive } from '../shared/types.js';
import { scanTar } from './tar.js';

const NAME = /^[\w-]+\.tar\.gz$/;
const TEMP_PREFIX = '.tmp-';

/** Manifest fields describing where an archive comes from. */
export const originFields = {
  instance: z.string(),
  mission: z.string(),
  gameBuild: z.string().nullable(),
  mods: z.array(z.object({ id: z.string(), name: z.string(), title: z.string() })),
};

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
