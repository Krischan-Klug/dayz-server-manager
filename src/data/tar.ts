import fs from 'node:fs';
import path from 'node:path';
import { createGunzip } from 'node:zlib';
import { ProcessFailed, runProcess } from '../process.js';

// GNU tar for writing and unpacking archives, and a reader of their entries that unpacks nothing,
// so an archive can be checked before tar sees it.

const BLOCK = 512;
/** Largest manifest or extended header that is read into memory */
const MAX_META_BYTES = 1024 * 1024;

/**
 * Runs the system `tar` (GNU tar) on `archive`. The archive is addressed relative to its folder,
 * because GNU tar reads a colon in the name as a remote host.
 */
export async function tar(mode: string, archive: string, args: string[] = []): Promise<void> {
  // Names and folders are taken literally, without escape sequences.
  await runProcess('tar', [mode, path.basename(archive), '--no-unquote', ...args], { cwd: path.dirname(archive), check: true }).catch((error: unknown) => {
    throw error instanceof ProcessFailed ? new Error(`tar: ${error.output.trim() || error.code}`) : error;
  });
}

/**
 * Unpacks an archive, or the given members of it, into `target`. Only for archives `ArchiveDir` validated.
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
