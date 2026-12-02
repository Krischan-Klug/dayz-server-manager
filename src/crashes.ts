import fs from 'node:fs';
import path from 'node:path';
import { writeAtomic } from './atomic.js';
import { HttpError } from './errors.js';
import { CLOCK_SLACK_MS, logKind, READ_FLAGS, wholeLines } from './logfiles.js';
import type { GameExit } from './server/runner.js';
import { fileStamp, formatDuration, messageOf } from './shared/format.js';
import type { LogKind, Origin } from './shared/types.js';

const KEEP = 10;
const LOG_LINES = 300;
/** Enough of a log's end for its last lines, without reading a huge file whole */
const TAIL_BYTES = 1024 * 1024;
const NAME = /^[\w-]+\.md$/;
const DUMP = /\.mdmp$/i;

interface CrashReportsOptions {
  dir: string;
  /** The game's profiles/ folder: server log, crash log and dumps */
  profilesDir: string;
  /** What the server ran with */
  origin: () => Origin;
  log: (text: string) => void;
}

/** The last `count` lines of a log. A link planted in its place is not followed. */
function tail(file: string, count: number): string {
  const handle = fs.openSync(file, READ_FLAGS);
  try {
    const { size } = fs.fstatSync(handle);
    // One byte more in front tells whether the range starts at the beginning of a line.
    const from = Math.max(0, size - TAIL_BYTES - 1);
    const buffer = Buffer.alloc(size - from);
    const read = fs.readSync(handle, buffer, 0, buffer.length, from);
    return wholeLines(buffer.subarray(0, read), from).lines.slice(-count).join('\n');
  } finally {
    fs.closeSync(handle);
  }
}

/** A fenced code block that the text cannot end early. */
function codeBlock(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}text\n${text}\n${fence}`;
}

const exitText = ({ code, signal }: GameExit) => (signal ? `signal ${signal}` : `code ${code}`);

/**
 * Crash reports: one Markdown file per unexpected exit of the game, the newest ten kept. A report
 * collects what is known about the run, without interpreting it: the exit, what the server ran
 * with, the end of the server log, the crash log and the names of the dumps written during it.
 */
export class CrashReports {
  constructor(private readonly options: CrashReportsOptions) {}

  /**
   * Writes the report of a run that started at `startedAt` and ended with `exit` and returns its
   * file name, for the crash event. Never throws: it runs in the crash recovery, which a failing
   * report must not stop.
   */
  record(startedAt: string, exit: GameExit): string | undefined {
    try {
      fs.mkdirSync(this.options.dir, { recursive: true });
      const base = fileStamp(new Date(exit.at));
      let name = `${base}.md`;
      for (let count = 2; fs.existsSync(path.join(this.options.dir, name)); count++) name = `${base}-${count}.md`;
      writeAtomic(path.join(this.options.dir, name), this.render(startedAt, exit));
      this.prune();
      this.options.log(`Crash report written: ${name}`);
      return name;
    } catch (error) {
      this.options.log(`Crash report not written: ${messageOf(error)}`);
      return undefined;
    }
  }

  /** Whether the report is still kept. */
  has(name: string): boolean {
    return NAME.test(name) && fs.existsSync(path.join(this.options.dir, name));
  }

  read(name: string): string {
    return fs.readFileSync(this.fileOf(name), 'utf8');
  }

  fileOf(name: string): string {
    if (!this.has(name)) throw new HttpError(404, 'Crash report not found');
    return path.join(this.options.dir, name);
  }

  /** Report files, newest first. */
  private files(): { name: string; mtimeMs: number }[] {
    if (!fs.existsSync(this.options.dir)) return [];
    return fs
      .readdirSync(this.options.dir)
      .filter((name) => NAME.test(name))
      .map((name) => ({ name, mtimeMs: fs.statSync(path.join(this.options.dir, name)).mtimeMs }))
      .sort((a, b) => b.mtimeMs - a.mtimeMs || (a.name < b.name ? 1 : -1));
  }

  private prune(): void {
    for (const { name } of this.files().slice(KEEP)) fs.rmSync(path.join(this.options.dir, name), { force: true });
  }

  /** Files directly in profiles/ that `matches` accepts and that were written during the run, newest first. */
  private written(matches: (name: string) => boolean, since: number): string[] {
    const dir = this.options.profilesDir;
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && matches(entry.name))
      .map((entry) => ({ name: entry.name, mtimeMs: fs.statSync(path.join(dir, entry.name)).mtimeMs }))
      .filter((file) => file.mtimeMs >= since - CLOCK_SLACK_MS)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .map((file) => file.name);
  }

  private render(startedAt: string, exit: GameExit): string {
    const since = Date.parse(startedAt);
    const origin = this.options.origin();
    const kind = (wanted: LogKind) => (name: string) => logKind(`profiles/${name}`) === wanted;
    const [serverLog] = this.written(kind('rpt'), since);
    const [crashLog] = this.written(kind('crash'), since);
    const dumps = this.written((name) => DUMP.test(name), since);
    const file = (name: string) => path.join(this.options.profilesDir, name);

    return [
      '# Crash report',
      '',
      `- Time: ${exit.at}`,
      `- Uptime: ${formatDuration(Date.parse(exit.at) - since)}`,
      `- Exit: ${exitText(exit)}`,
      `- Started: ${startedAt}`,
      `- Instance: ${origin.instance}`,
      `- Game build: ${origin.gameBuild ?? 'unknown'}`,
      `- Mission: ${origin.mission}`,
      '',
      '## Mods',
      '',
      ...(origin.mods.length > 0 ? origin.mods.map((mod) => `- ${mod.title} (@${mod.name}, ${mod.id})`) : ['None']),
      '',
      `## Server log${serverLog ? `: ${serverLog}, last ${LOG_LINES} lines` : ''}`,
      '',
      serverLog ? codeBlock(tail(file(serverLog), LOG_LINES)) : 'None written during this run.',
      '',
      `## Crash log${crashLog ? `: ${crashLog}` : ''}`,
      '',
      crashLog ? codeBlock(tail(file(crashLog), LOG_LINES)) : 'None written during this run.',
      '',
      '## Dump files',
      '',
      ...(dumps.length > 0 ? dumps.map((name) => `- ${name}`) : ['None written during this run.']),
      '',
    ].join('\n');
  }
}
