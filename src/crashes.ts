import fs from 'node:fs';
import path from 'node:path';
import { HttpError, messageOf } from './errors.js';
import type { HostExit } from './server/host.js';
import type { CrashReport, Origin } from './shared/types.js';

const KEEP = 10;
const LOG_LINES = 300;
/** Enough of a log's end for its last lines, without reading a huge file whole */
const TAIL_BYTES = 1024 * 1024;
const NAME = /^[\w-]+\.md$/;

export interface CrashReportsOptions {
  dir: string;
  /** The game's profiles/ folder: server log, crash log and dumps */
  profilesDir: string;
  /** What the server ran with */
  origin: () => Origin;
  log: (text: string) => void;
}

/** The last `count` lines of a file. */
function tail(file: string, count: number): string {
  const handle = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(handle).size;
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    fs.readSync(handle, buffer, 0, length, size - length);
    const lines = buffer.toString('utf8').split(/\r?\n/);
    if (lines.at(-1) === '') lines.pop();
    // A cut-off first line is dropped unless the whole file was read.
    return lines.slice(length < size ? 1 : 0).slice(-count).join('\n');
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

function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const [hours, minutes] = [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60)];
  if (hours > 0) return `${hours} h ${minutes} min`;
  if (minutes > 0) return `${minutes} min ${seconds % 60} s`;
  return `${seconds} s`;
}

const exitText = ({ code, signal }: HostExit) => (signal ? `signal ${signal}` : `code ${code}`);

/**
 * Crash reports: one Markdown file per unexpected exit of the game, the newest ten kept. A report
 * collects what is known about the run, without interpreting it: the exit, what the server ran
 * with, the end of the server log, the crash log and the names of the dumps written during it.
 */
export class CrashReports {
  constructor(private readonly options: CrashReportsOptions) {}

  /**
   * Writes the report of a run that started at `startedAt` and ended with `exit`. Never throws:
   * it runs in the crash recovery, which a failing report must not stop.
   */
  record(startedAt: string, exit: HostExit): void {
    try {
      fs.mkdirSync(this.options.dir, { recursive: true });
      const base = new Date(exit.at).toLocaleString('sv-SE').replace(' ', '_').replaceAll(':', '-');
      let name = `${base}.md`;
      for (let count = 2; fs.existsSync(path.join(this.options.dir, name)); count++) name = `${base}-${count}.md`;
      fs.writeFileSync(path.join(this.options.dir, name), this.render(startedAt, exit));
      this.prune();
      this.options.log(`Crash report written: ${name}`);
    } catch (error) {
      this.options.log(`Crash report not written: ${messageOf(error)}`);
    }
  }

  /** Newest first. */
  list(): CrashReport[] {
    return this.files().map(({ name }) => {
      const head = fs.readFileSync(path.join(this.options.dir, name), 'utf8').slice(0, 2000);
      const field = (label: string) => new RegExp(`^- ${label}: (.+)$`, 'm').exec(head)?.[1] ?? '';
      return { name, at: field('Time'), uptime: field('Uptime'), exit: field('Exit') };
    });
  }

  read(name: string): string {
    return fs.readFileSync(this.fileOf(name), 'utf8');
  }

  fileOf(name: string): string {
    const file = path.join(this.options.dir, name);
    if (!NAME.test(name) || !fs.existsSync(file)) throw new HttpError(404, 'Crash report not found');
    return file;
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

  /** Files in profiles/ matching `pattern` that were written during the run, newest first. */
  private written(pattern: RegExp, since: number): string[] {
    const dir = this.options.profilesDir;
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && pattern.test(entry.name))
      .map((entry) => ({ name: entry.name, mtimeMs: fs.statSync(path.join(dir, entry.name)).mtimeMs }))
      // A second of slack for file systems that round modification times.
      .filter((file) => file.mtimeMs >= since - 1000)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .map((file) => file.name);
  }

  private render(startedAt: string, exit: HostExit): string {
    const since = Date.parse(startedAt);
    const origin = this.options.origin();
    const [serverLog] = this.written(/\.rpt$/i, since);
    const [crashLog] = this.written(/^crash.*\.log$/i, since);
    const dumps = this.written(/\.mdmp$/i, since);
    const file = (name: string) => path.join(this.options.profilesDir, name);

    return [
      '# Crash report',
      '',
      `- Time: ${exit.at}`,
      `- Uptime: ${duration(Date.parse(exit.at) - since)}`,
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
