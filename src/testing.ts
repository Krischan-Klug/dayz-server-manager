// Helpers shared by the test files; not part of the build (see tsconfig.build.json).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach } from 'vitest';
import { scanTar } from './data/tar.js';
import { HttpError } from './errors.js';
import type { ScryptCost } from './passwords.js';
import type { Downtime, StoppedTask } from './server/downtime.js';
import type { GameExit, Runner, RunnerListener, RunnerStats, RunnerStatus, StopSignal } from './server/runner.js';

const created: string[] = [];
// Each test file loads this module afresh, so this removes what that file created once it is done.
afterAll(() => {
  for (const dir of created.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A new empty folder, removed after the test file. */
export function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dzm-'));
  created.push(dir);
  return dir;
}

/** A password hash cost for tests (`UserStore`'s third argument): a millisecond instead of a tenth of a second per hash. */
export const CHEAP_PASSWORDS: ScryptCost = { N: 2 ** 10, r: 8, p: 1 };

/** Lets every pending promise chain run, for code that runs on in the background without a timer. */
export const settle = () => new Promise((resolve) => setImmediate(resolve));

/** The entry names of a `.tar.gz`, in their order. */
export async function entriesOf(archive: string): Promise<string[]> {
  const entries: string[] = [];
  await scanTar(archive, (entry) => void entries.push(entry.path));
  return entries;
}

/** A path for a file in a new temp folder; the file itself does not exist yet. */
export const tempFile = (name: string) => path.join(tempDir(), name);

/**
 * A temp folder that is new for every test of the calling file, with helpers for the files in it.
 * Paths are relative to the folder.
 */
export function testFolder() {
  let root = '';
  beforeEach(() => {
    root = tempDir();
  });
  const at = (file = '') => path.join(root, file);
  return {
    at,
    put(file: string, content: string | Buffer): void {
      fs.mkdirSync(path.dirname(at(file)), { recursive: true });
      fs.writeFileSync(at(file), content);
    },
    text: (file: string) => fs.readFileSync(at(file), 'utf8'),
    exists: (file: string) => fs.existsSync(at(file)),
  };
}

/** A mission's cfgeconomycore.xml: one registered folder, `extra` with `Cars.xml`, and comments to keep. */
export const ECONOMY_CORE = `<?xml version="1.0" encoding="UTF-8"?>
<economycore>
\t<classes>
\t\t<rootclass name="Inventory_Base" /> <!-- keep me -->
\t</classes>
\t<!-- <ce folder="disabled"><file name="x.xml" type="types" /></ce> -->
\t<ce folder="extra">
\t\t<file name="Cars.xml" type="types" />
\t</ce>
</economycore>
`;

/** A types.xml with a loot type of each name. */
export const typesXml = (...names: string[]) => `<types>\n${names.map((name) => `<type name="${name}"><nominal>1</nominal></type>`).join('\n')}\n</types>`;

/**
 * The game as backups and config packages see it, with no rule of its own: it runs the task as it
 * is and notes what the task declared. Stopping the game for the task and starting it again
 * afterwards is the controller's, and tested with the controller.
 */
export class StoppedGame implements Downtime {
  /** Each operation so far, and whether its task declared a change */
  readonly ran: { operation: string; changing: boolean }[] = [];

  /** `onChanging` runs when a task declares its first change, for a look at what is on disk by then. */
  constructor(
    readonly cleanStop = true,
    private readonly onChanging: () => void = () => {},
  ) {}

  async whileStopped(operation: string, task: StoppedTask): Promise<void> {
    const run = { operation, changing: false };
    this.ran.push(run);
    await task(() => {
      run.changing = true;
      this.onChanging();
    });
  }
}

/** An in-memory runner. The test drives connections, exits and the `stopping` announcement. */
export class FakeRunner implements Runner {
  reachable = false;
  closed = false;
  listener?: RunnerListener;
  game?: { pid: number; startedAt: string };
  readonly starts: string[][] = [];
  readonly signals: StopSignal[] = [];
  /** The next starts fail with this error, without starting anything */
  failStarts = 0;
  /** The next start starts the game, but its answer is lost */
  loseAnswer = false;
  /** Signals the game ignores, like a game that hangs while saving */
  ignored: StopSignal[] = [];

  current(): RunnerStatus {
    return { running: Boolean(this.game), pid: this.game?.pid ?? null, startedAt: this.game?.startedAt ?? null, exit: null, stopping: false };
  }

  async status(): Promise<RunnerStatus> {
    if (!this.reachable) throw new HttpError(503, 'The server container is not reachable');
    return this.current();
  }

  watch(listener: RunnerListener): void {
    this.listener = listener;
  }

  close(): void {
    this.closed = true;
  }

  connect(status: Partial<RunnerStatus> = {}): void {
    this.reachable = true;
    this.listener!.connected({ ...this.current(), ...status });
  }

  disconnect(): void {
    this.reachable = false;
    this.listener!.disconnected('gone');
  }

  async start(args: string[]): Promise<RunnerStatus> {
    if (!this.reachable) throw new HttpError(503, 'The server container is not reachable');
    this.starts.push(args);
    if (this.failStarts > 0) {
      this.failStarts--;
      throw new HttpError(500, 'Server container: Could not start the server');
    }
    if (this.game) throw new HttpError(409, 'Server container: The server is already running');
    this.game = { pid: 100 + this.starts.length, startedAt: new Date().toISOString() };
    if (this.loseAnswer) {
      this.loseAnswer = false;
      throw new HttpError(503, 'The server container is not reachable');
    }
    return this.current();
  }

  async stop(signal: StopSignal): Promise<void> {
    if (!this.reachable) throw new HttpError(503, 'The server container is not reachable');
    this.signals.push(signal);
    if (!this.game) throw new HttpError(409, 'The server is not running');
    // The game shuts down cleanly on SIGTERM and exits with a code (measured: 255); a kill ends it by the signal.
    if (!this.ignored.includes(signal)) setTimeout(() => this.exit(signal === 'SIGKILL' ? { signal } : { code: 255 }), 1);
  }

  async stats(): Promise<RunnerStats> {
    return { cpu: this.game ? 50 : null, memory: this.game ? 1024 : null, memoryTotal: 8192 };
  }

  exit(exit: Partial<GameExit> = {}): void {
    const startedAt = this.game?.startedAt ?? '';
    this.game = undefined;
    this.listener?.exit({ code: null, signal: null, at: new Date().toISOString(), startedAt, ...exit });
  }
}
