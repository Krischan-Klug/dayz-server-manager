import fs from 'node:fs';
import path from 'node:path';
import { writeAtomic } from './atomic.js';
import { HttpError } from './errors.js';
import { readEnd, runLogs } from './logfiles.js';
import type { GameExit } from './server/runner.js';
import { fileStamp, formatDuration, messageOf } from './shared/format.js';
import type { Origin } from './shared/types.js';

const KEEP = 10;
const LOG_LINES = 300;
/** Enough of a log's end for its last lines, without reading a huge file whole */
const TAIL_BYTES = 1024 * 1024;
const NAME = /^[\w-]+\.md$/;
const DUMP = /\.mdmp$/i;

interface CrashReportsOptions {
  dir: string;
  /** The server folder: the server log, the crash log and the dumps are in its profiles/ */
  serverDir: string;
  /** What the server ran with */
  origin: () => Origin;
  log: (text: string) => void;
}

/** The last `LOG_LINES` lines of a log. */
const tail = (file: string) => readEnd(file, undefined, TAIL_BYTES).lines.slice(-LOG_LINES).join('\n');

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

  private render(startedAt: string, exit: GameExit): string {
    const origin = this.options.origin();
    const written = runLogs(this.options.serverDir, startedAt, (kind, name) => kind === 'rpt' || kind === 'crash' || DUMP.test(name));
    const serverLog = written.find((log) => log.kind === 'rpt');
    const crashLog = written.find((log) => log.kind === 'crash');
    const dumps = written.filter((log) => DUMP.test(log.name));

    return [
      '# Crash report',
      '',
      `- Time: ${exit.at}`,
      `- Uptime: ${formatDuration(Date.parse(exit.at) - Date.parse(startedAt))}`,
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
      `## Server log${serverLog ? `: ${serverLog.name}, last ${LOG_LINES} lines` : ''}`,
      '',
      serverLog ? codeBlock(tail(serverLog.file)) : 'None written during this run.',
      '',
      `## Crash log${crashLog ? `: ${crashLog.name}` : ''}`,
      '',
      crashLog ? codeBlock(tail(crashLog.file)) : 'None written during this run.',
      '',
      '## Dump files',
      '',
      ...(dumps.length > 0 ? dumps.map((dump) => `- ${dump.name}`) : ['None written during this run.']),
      '',
    ].join('\n');
  }
}
