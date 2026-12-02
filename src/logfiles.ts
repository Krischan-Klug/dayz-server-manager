import fs from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { HttpError } from './errors.js';
import type { LogChunk, LogFile, LogKind, LogSearch } from './shared/types.js';

/** Logs and dumps the game and mods write at runtime. Never configuration, never worth keeping long. */
export const RUNTIME_EXTENSIONS = ['log', 'rpt', 'adm', 'mdmp'];
export const RUNTIME_FILE = new RegExp(`\\.(${RUNTIME_EXTENSIONS.join('|')})$`, 'i');

/** The logs the game writes into profiles/, by name. */
const PROFILE_LOGS: [LogKind, RegExp][] = [
  ['rpt', /\.rpt$/i],
  ['adm', /\.adm$/i],
  ['script', /^script.*\.log$/i],
  ['crash', /^crash.*\.log$/i],
];
/** The game writes one of these into the server folder on every start. */
const ERROR_LOG = /^error_.*\.log$/i;

const MAX_HITS = 500;
/** A hit shows this much of its line */
const HIT_CHARS = 1000;
/** Refuses to follow a link planted in a log's place; Windows has no such flag. */
export const READ_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
/** Slack for file systems that round modification times */
export const CLOCK_SLACK_MS = 1000;

/**
 * What a file is, by its path relative to the server folder (with `/`): a log of one of the kinds
 * the Console lists, `other` for the rest of what the game and mods write at runtime (mods' own
 * logs, dumps), else null. Pruning and listing both go by this.
 */
export function logKind(relative: string): LogKind | 'other' | null {
  const parts = relative.split('/');
  const name = parts.at(-1)!;
  if (parts.length === 1) return ERROR_LOG.test(name) ? 'error' : null;
  if (parts[0] !== 'profiles' || !RUNTIME_FILE.test(name)) return null;
  if (parts.length > 2) return 'other';
  return PROFILE_LOGS.find(([, pattern]) => pattern.test(name))?.[0] ?? 'other';
}

interface RuntimeFile {
  /** Relative to the server folder, with `/` */
  relative: string;
  kind: LogKind | 'other';
  stat: fs.Stats;
}

/** Everything `logKind` knows in profiles/ and the server folder. Links are never followed. */
function runtimeFiles(serverDir: string): RuntimeFile[] {
  const profiles = path.join(serverDir, 'profiles');
  const entries = [
    ...(fs.existsSync(serverDir) ? fs.readdirSync(serverDir, { withFileTypes: true }) : []),
    ...(fs.existsSync(profiles) ? fs.readdirSync(profiles, { recursive: true, withFileTypes: true }) : []),
  ];
  return entries.flatMap((entry) => {
    if (!entry.isFile()) return [];
    const file = path.join(entry.parentPath, entry.name);
    const relative = path.relative(serverDir, file).split(path.sep).join('/');
    const kind = logKind(relative);
    return kind ? [{ relative, kind, stat: fs.statSync(file) }] : [];
  });
}

/**
 * The lines of `bytes`, which were read from byte `from` of a file. Read from inside the file, the
 * part up to the first line break is a cut line and left out, unless the bytes are all one long
 * line. Returns the lines and the byte range they cover.
 */
export function wholeLines(bytes: Buffer, from: number): { lines: string[]; start: number; end: number } {
  let start = from;
  const newline = from > 0 ? bytes.indexOf(0x0a) : -1;
  if (newline >= 0 && newline < bytes.length - 1) {
    bytes = bytes.subarray(newline + 1);
    start += newline + 1;
  }
  // A line break is never part of a multi-byte character, so the text splits cleanly; bytes that
  // are not UTF-8 become replacement characters.
  const lines = bytes.toString('utf8').split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return { lines, start, end: start + bytes.length };
}

/** Files of one kind share a name pattern: the same name with other numbers, e.g. a timestamp. */
const seriesOf = (relative: string) => relative.replace(/\d+/g, '#');

/**
 * Deletes old logs and dumps: of every kind of file, the newest `keep` by modification time stay.
 * Returns how many files were deleted.
 */
export function pruneLogs(serverDir: string, keep: number): number {
  const series = new Map<string, RuntimeFile[]>();
  for (const file of runtimeFiles(serverDir)) {
    const key = seriesOf(file.relative);
    series.set(key, [...(series.get(key) ?? []), file]);
  }
  let deleted = 0;
  for (const files of series.values()) {
    for (const { relative } of files.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs).slice(keep)) {
      fs.rmSync(path.join(serverDir, relative), { force: true });
      deleted++;
    }
  }
  return deleted;
}

/**
 * The game's logs for the Console: listed, read in parts from the end, searched and downloaded.
 * A log is named by its file name alone and only accepted while it is in the listing.
 */
export class LogFiles {
  constructor(
    private readonly serverDir: string,
    /** When the running server started, null while it is stopped */
    private readonly startedAt: () => string | null,
  ) {}

  /** Newest first. */
  list(): LogFile[] {
    const startedAt = this.startedAt();
    const since = startedAt ? Date.parse(startedAt) - CLOCK_SLACK_MS : Infinity;
    return runtimeFiles(this.serverDir)
      .flatMap(({ relative, kind, stat }) =>
        kind === 'other'
          ? []
          : [{ name: path.posix.basename(relative), kind, size: stat.size, modified: stat.mtime.toISOString(), current: stat.mtimeMs >= since }],
      )
      .sort((a, b) => b.modified.localeCompare(a.modified) || a.name.localeCompare(b.name));
  }

  /**
   * Whole lines ending at byte `before` (the end of the file by default), at most `limit` bytes.
   * The start moves forward to the next line; a single line longer than `limit` comes cut.
   */
  async read(name: string, before: number | undefined, limit: number): Promise<LogChunk> {
    const handle = await this.open(name);
    try {
      const { size } = await handle.stat();
      const end = Math.min(before ?? size, size);
      // One byte more in front tells whether the range starts at the beginning of a line.
      const from = Math.max(0, end - limit - 1);
      const buffer = Buffer.alloc(end - from);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, from);
      return { ...wholeLines(buffer.subarray(0, bytesRead), from), size };
    } finally {
      await handle.close();
    }
  }

  /** Lines that contain `query`, ignoring case, the first 500. */
  async search(name: string, query: string): Promise<LogSearch> {
    const input = (await this.open(name)).createReadStream();
    const needle = query.toLowerCase();
    const hits: LogSearch['hits'] = [];
    let line = 0;
    let truncated = false;
    try {
      for await (const text of readline.createInterface({ input, crlfDelay: Infinity })) {
        line++;
        if (!text.toLowerCase().includes(needle)) continue;
        if (hits.length === MAX_HITS) {
          truncated = true;
          break;
        }
        hits.push({ line, text: text.slice(0, HIT_CHARS) });
      }
    } finally {
      input.destroy();
    }
    return { hits, truncated };
  }

  /** The whole file. */
  async stream(name: string): Promise<Readable> {
    return (await this.open(name)).createReadStream();
  }

  private async open(name: string): Promise<FileHandle> {
    const file = runtimeFiles(this.serverDir).find((candidate) => candidate.kind !== 'other' && path.posix.basename(candidate.relative) === name);
    if (!file) throw new HttpError(404, 'Log file not found');
    return fs.promises.open(path.join(this.serverDir, file.relative), READ_FLAGS);
  }
}
