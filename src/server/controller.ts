import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { unattended } from '../actor.js';
import type { ConfigStore } from '../config/store.js';
import type { CrashReports } from '../crashes.js';
import { HttpError } from '../errors.js';
import type { RecordEvent } from '../events.js';
import { pruneLogs } from '../logfiles.js';
import type { LogBus } from '../logs.js';
import type { PlayerTracker } from '../players/tracker.js';
import { messageOf, plural } from '../shared/format.js';
import { modTitle } from '../shared/mods.js';
import type { ConfigCheck, ContentConfig, EventData, Finding, ModRef, Progress, ServerState, StartedMods, Status } from '../shared/types.js';
import { steamProgress } from '../steam/progress.js';
import type { SteamCmd } from '../steam/steamcmd.js';
import { launchArgs, writeBattlEyeCfg, writeServerCfg } from './cfg.js';
import type { Downtime, StoppedTask, StoppedWork } from './downtime.js';
import { installMods, mirrorOf } from './mods.js';
import { parsePlayers, RconClient } from './rcon.js';
import type { GameExit, Runner, RunnerStatus, StopSignal } from './runner.js';

const TIMING = {
  /** Also keeps the RCon session alive: BattlEye drops a client that sends nothing for 45 s. */
  rconPollMs: 15_000,
  /** A server that has not answered RCon by then counts as running anyway. */
  readyTimeoutMs: 3 * 60_000,
  /**
   * A server that has answered RCon in this run and then does not for this long counts as not
   * responding. The poll reconnects meanwhile, so a short loss passes unnoticed.
   */
  unresponsiveMs: 60_000,
  /**
   * A clean shutdown (RCon `#shutdown` or SIGTERM: the game saves and exits on both) takes about
   * 12 s. A game still running after this gets SIGTERM as a second clean request.
   */
  stopRepeatMs: 60_000,
  /**
   * SIGKILL only once the game still runs this long after the stop began: a kill while it saves
   * can corrupt the world, and saving a large world takes minutes.
   */
  killAfterMs: 10 * 60_000,
  /** How long a stop waits for the exit after SIGKILL before it gives up */
  killWaitMs: 30_000,
  /** Pause before restarting a crashed server, and the first pause before retrying a failed start */
  crashRestartMs: 10_000,
};
/** Crashes and failed unattended starts within this window count toward the limit. */
const CRASH_WINDOW_MS = 10 * 60_000;
const CRASH_LIMIT = 5;
/** The longest pause between retries of a failed start */
const MAX_RETRY_MS = 5 * 60_000;

/** Which updates to install before a start. */
export interface UpdatePolicy {
  game: boolean;
  mods: boolean;
}

export interface RestartOptions {
  /** Why, as the `restarted` event names it: `manual restart`, or the reasons of a planned one */
  reason: string;
  /**
   * Done while the game is stopped, a backup for instance. Work that fails ends the restart as it
   * ends any `whileStopped`, so work that must not keep the server down never fails (see
   * `Backups.duringRestart`).
   */
  work?: StoppedWork;
  /** Overrides the update settings for this one restart */
  update?: UpdatePolicy;
}

/** A restart without work of its own. */
const NO_WORK: StoppedWork = { operation: 'Restarting', task: async () => {} };

/** The state of the game process, without what costs a look at the disk. */
export interface RunStatus extends Pick<Status, 'state' | 'startedAt' | 'rconConnected' | 'players'> {
  /** How many players are online; null while nobody can know: the game is down or RCon is not connected */
  playersOnline: number | null;
}

/** The ports of the game: its game port, the Steam query port and the RCon port. */
export interface Ports {
  game: number;
  query: number;
  rcon: number;
}

export type ServerSteam = Pick<SteamCmd, 'configured' | 'modDir' | 'update' | 'installedBuild'>;

interface ControllerOptions {
  serverDir: string;
  ports: Ports;
  /** Where RCon reaches the game: the host name of the `server` container */
  rconHost: string;
  rconPassword: string;
  /** In-game admin password, asked for at every start; empty turns #login off */
  adminPassword: () => string;
  /** Runs the game process */
  runner: Runner;
  store: ConfigStore;
  steam: ServerSteam;
  /** Writes a report when the game exits unexpectedly */
  crashes: Pick<CrashReports, 'record'>;
  log: LogBus;
  record: RecordEvent;
  /** Follows who is online, from RCon */
  tracker: PlayerTracker;
  /** Checks the config files the server is about to start with. */
  checkContent: () => Finding[];
  /** Overrides the timings, for tests. */
  timing?: Partial<typeof TIMING>;
}

/** A game process the runner runs for this manager, with what supervising it needs. */
class Run {
  readonly exited: Promise<void>;
  private resolveExited!: () => void;
  /** Counts the run as ready when RCon does not answer in time */
  readyTimer?: NodeJS.Timeout;
  rconPoll?: NodeJS.Timeout;
  /** Why RCon did not connect, as last logged */
  rconError: string | null = null;
  /** RCon has answered: from then on a lost connection means the game does not respond */
  rconSeen = false;
  /** When the poll first found RCon lost after it had answered */
  rconLostAt: number | null = null;
  unresponsiveSince: string | null = null;

  /** `startedAt` is from the runner's clock, like the times of its exits. */
  constructor(readonly startedAt: string) {
    this.exited = new Promise<void>((resolve) => (this.resolveExited = resolve));
  }

  /** Stops supervising; the game itself is not touched. */
  stopTimers(): void {
    clearTimeout(this.readyTimer);
    clearInterval(this.rconPoll);
  }

  /** The game has exited. */
  end(): void {
    this.stopTimers();
    this.resolveExited();
  }
}

/** Resolves true when `promise` settles within `ms`. */
async function within(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([promise.then(() => true), new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

const minutes = (ms: number) => plural(Math.round(ms / 60_000), 'minute');

/**
 * Controls the DayZ server: install/update, start, stop, crash recovery and RCon. The process
 * itself runs in the runner, so it outlives the manager; a new manager takes it over.
 * Operations never overlap; a second one is rejected while one is running.
 *
 * While the server is wanted (it was started and not stopped on purpose), a crash or a failed
 * start nobody waits for is retried, until too many failures pile up within ten minutes.
 */
/** What a start reads of the mod lists: which mods, in which order. A mod's title and notes about it reach no game. */
function startedMods({ mods, serverMods }: Pick<ContentConfig, 'mods' | 'serverMods'>): StartedMods {
  const read = (list: ModRef[]) => list.map(({ id, name }) => ({ id, name }));
  return { mods: read(mods), serverMods: read(serverMods) };
}

export class ServerController implements Downtime {
  private currentState: ServerState = 'stopped';
  private isBusy = false;
  /**
   * What runs, in one sentence, with where it is right now. One value, so the two cannot drift
   * apart: a new sentence starts without the progress of the last one.
   */
  private operation: { text: string; progress: Progress | null } | null = null;

  private readonly rcon = new RconClient();
  private run?: Run;
  private lastExit?: GameExit;
  /** The server is to run: it runs, or the manager is about to start it on its own, on boot or after a crash or a failed start */
  private wanted = false;
  /**
   * Where the runner is, as far as the boot decision (take over or auto-start) goes: not seen yet,
   * decided with, or shutting down, so that the decision is made again once it is back.
   */
  private runnerPhase: 'new' | 'ready' | 'stopping' = 'new';
  /** The runner announced its shutdown while an operation ran: stop the game once it is done */
  private shutdownPending = false;
  private lastError: string | null = null;
  private restartNeeded = false;
  /** The mod lists the current start reads; mods moved and put back need no restart */
  private startedMods?: StartedMods;
  /** A poll is under way on the one RCon client */
  private polling = false;
  private retryTimer?: NodeJS.Timeout;
  /** Hear each exit of the game, see `watchExits` */
  private readonly exitListeners: (() => void)[] = [];
  /** Failed starts in a row, for the backoff */
  private failedStarts = 0;
  /** Times of crashes and failed unattended starts */
  private failures: number[] = [];

  private readonly timing: typeof TIMING;

  constructor(private readonly options: ControllerOptions) {
    this.timing = { ...TIMING, ...options.timing };
    this.rcon.onMessage = (text) => options.tracker.message(text);
  }

  get state(): ServerState {
    return this.currentState;
  }

  /** An operation runs; another one is refused until it is done. */
  get busy(): boolean {
    return this.isBusy;
  }

  /**
   * The game is installed: Steam's manifest names its build. The one answer to it, for the start,
   * which installs a game that is not, the setup and the Updates card.
   */
  get installed(): boolean {
    return this.options.steam.installedBuild() !== null;
  }

  /** The game runs, or waits to be started again after a crash or a failed start: an operation that stops it starts it again. */
  get up(): boolean {
    return Boolean(this.run) || this.wanted;
  }

  get cleanStop(): boolean {
    // A clean shutdown, through RCon or SIGTERM, ends with an exit code (255).
    return this.lastExit === undefined || this.lastExit.code !== null;
  }

  /** The state of the game process, from memory: what the polling parts of the manager follow. */
  runStatus(): RunStatus {
    const rconConnected = this.rcon.connected;
    const players = rconConnected ? this.options.tracker.list() : [];
    return {
      state: this.currentState,
      startedAt: this.run?.startedAt ?? null,
      rconConnected,
      players,
      playersOnline: rconConnected ? players.length : null,
    };
  }

  /** Everything the Overview shows of the server. */
  status(): Omit<Status, 'name' | 'maxPlayers' | 'mission' | 'timeZone' | 'modules' | 'restart' | 'updates'> {
    const { state, startedAt, rconConnected, players } = this.runStatus();
    return {
      state,
      startedAt,
      rconConnected,
      players,
      operation: this.operation?.text ?? null,
      progress: this.operation?.progress ?? null,
      busy: this.isBusy,
      installed: this.installed,
      steamConfigured: this.options.steam.configured,
      runnerConnected: this.options.runner.reachable,
      unresponsiveSince: this.run?.unresponsiveSince ?? null,
      lastError: this.lastError,
      restartNeeded: this.restartNeeded || this.modsChanged(),
      startedMods: this.run || this.isBusy ? (this.startedMods ?? null) : null,
    };
  }

  /** The config check of the files as they are now, once they are at rest. */
  configCheck(): ConfigCheck {
    if (!this.installed) return { state: 'not-installed' };
    if (this.isBusy) return { state: 'busy' };
    return { state: 'checked', findings: this.options.checkContent() };
  }

  /** The running game was started with other mod lists than the saved ones. */
  private modsChanged(): boolean {
    if (!this.startedMods || !(this.run || this.isBusy)) return false;
    const { mods, serverMods } = this.options.store.load().content;
    return !isDeepStrictEqual(this.startedMods, startedMods({ mods, serverMods }));
  }

  /**
   * Notes a change that only the next start applies: content other than the mod lists, config
   * files, economy files and the settings written into serverDZ.cfg. A server that is down picks
   * it up anyway. The mod lists are compared with those of the start instead, see `modsChanged`.
   */
  markRestartNeeded(): void {
    if (this.run || this.isBusy) this.restartNeeded = true;
  }

  /**
   * Follows the runner. Once it is reachable, a running server is taken over; otherwise
   * the server is started when the settings ask for it.
   */
  attach(): void {
    this.options.runner.watch({
      connected: (status) => this.onConnected(status),
      disconnected: (reason) => this.log(`Server container not reachable: ${reason}`),
      line: (text, at) => this.options.log.push('server', text, at),
      exit: (exit) => {
        this.lastExit = exit;
        // A run is named by its start time; the time of an exit can equal the next run's start.
        if (this.run && exit.startedAt === this.run.startedAt) this.onExit(exit);
      },
      stopping: () => this.onStopping(),
    });
  }

  /** Lets go of the server for a manager shutdown. The server keeps running. */
  detach(): void {
    this.options.runner.close();
    this.run?.stopTimers();
    clearTimeout(this.retryTimer);
    this.rcon.close();
  }

  start(): Promise<void> {
    return this.exclusive(async () => {
      const wasRunning = Boolean(this.run);
      await this.doStart();
      if (!wasRunning) this.options.record('started', 'Server started');
    });
  }

  stop(): Promise<void> {
    return this.exclusive(async () => {
      const wasRunning = Boolean(this.run);
      await this.doStop();
      if (wasRunning) this.options.record('stopped', 'Server stopped');
    });
  }

  /** Stops the game and starts it again, also when it was down, with `work` in between; recorded as `restarted` once the game is started. */
  async restart({ reason, work = NO_WORK, update }: RestartOptions): Promise<void> {
    await this.downtime(work.operation, work.task, { startAlways: true, update });
    this.options.record('restarted', `Restarted: ${reason}`);
  }

  whileStopped(operation: string, task: StoppedTask): Promise<void> {
    return this.downtime(operation, task, { startAlways: false });
  }

  /** Calls `listener` each time the game exits, whatever ended it. */
  watchExits(listener: () => void): void {
    this.exitListeners.push(listener);
  }

  async command(command: string): Promise<string> {
    if (!this.rcon.connected) throw new HttpError(409, this.run ? 'RCon is not connected yet, try again in a moment' : 'The server is not running');
    return this.rcon.command(command);
  }

  private log(text: string): void {
    this.options.log.push('manager', text);
  }

  /**
   * The one way the game is stopped for something and started again, see `Downtime.whileStopped`.
   * With `startAlways` the game is started afterwards also when it was down, as by Start: when
   * that fails, nobody tries again. `update` overrides the update settings for the start.
   */
  private downtime(operation: string, task: StoppedTask, { startAlways, update }: { startAlways: boolean; update?: UpdatePolicy }): Promise<void> {
    return this.exclusive(async () => {
      const wasUp = this.up;
      await this.doStop();
      this.setOperation(operation);
      let changing = false;
      try {
        await task(() => (changing = true));
      } catch (error) {
        // The task's error stays the outcome; a failed start is retried and recorded by startAgain.
        if (wasUp && !changing) await this.startAgain(update).catch(() => {});
        throw error;
      }
      if (wasUp) await this.startAgain(update);
      else if (startAlways) await this.doStart(update);
    });
  }

  /** Names what runs from now on, null for nothing. */
  private setOperation(text: string | null): void {
    this.operation = text === null ? null : { text, progress: null };
  }

  /** Where the operation is now; null leaves it as it is, and without an operation there is nothing to place. */
  private setProgress(progress: Progress | null): void {
    if (this.operation && progress) this.operation.progress = progress;
  }

  private async exclusive(operation: () => Promise<void>): Promise<void> {
    if (this.isBusy) throw new HttpError(409, 'Another operation is in progress');
    this.isBusy = true;
    this.lastError = null;
    try {
      await operation();
    } catch (error) {
      this.lastError = messageOf(error);
      this.log(`Error: ${this.lastError}`);
      throw error;
    } finally {
      if (!this.run) this.currentState = 'stopped';
      if (this.currentState !== 'starting') this.setOperation(null);
      this.isBusy = false;
      if (this.shutdownPending) {
        this.shutdownPending = false;
        this.shutDown();
      }
    }
  }

  private onConnected(status: RunnerStatus): void {
    this.log('Connected to the server container');
    // The runner keeps the last exit, so how the game ended survives a manager restart.
    if (status.exit) this.lastExit = status.exit;
    if (status.running && !this.run && !this.isBusy) {
      this.log(`Server is already running (pid ${status.pid}), taking it over`);
      // What it read is not known; changes from here on are compared with the mods as they are now.
      this.startedMods = startedMods(this.options.store.load().content);
      this.begin(status.startedAt ?? new Date().toISOString());
    } else if (!status.running && this.run) {
      // It ended while the connection was down; without its exit, the server container lost it.
      const { startedAt } = this.run;
      const exit = status.exit?.startedAt === startedAt ? status.exit : { code: null, signal: null, at: new Date().toISOString(), startedAt };
      this.lastExit = exit;
      this.onExit(exit);
    }
    const decided = this.runnerPhase === 'ready';
    this.runnerPhase = status.stopping ? 'stopping' : 'ready';
    if (!decided && !status.stopping && !status.running) this.autoStart();
  }

  /** Starts an installed server on boot. The first install is a download of several gigabytes that someone asks for. */
  private autoStart(): void {
    try {
      if (!this.installed) {
        this.log('Server is not installed. Install it with "Install and start" in the UI.');
      } else if (this.options.store.load().instance.autoStart) {
        this.wanted = true;
        this.startUnattended();
      }
    } catch (error) {
      this.log(`Invalid config: ${messageOf(error)}`);
    }
  }

  /**
   * A start nobody waits for: on boot, after a crash, or a retry. A failure is retried. It is the
   * manager's own work, also when it retries a start a user asked for.
   */
  private startUnattended(): void {
    unattended(() => {
      if (!this.wanted || this.run) return;
      // Another operation decides for itself; look again later.
      if (this.isBusy) {
        this.retryTimer = setTimeout(() => this.startUnattended(), this.timing.crashRestartMs);
        return;
      }
      this.start().catch((error) => this.startFailed(error));
    });
  }

  /** Starts the game again after an operation stopped it; a failure is retried like a crash. */
  private async startAgain(override?: UpdatePolicy): Promise<void> {
    try {
      await this.doStart(override);
    } catch (error) {
      this.startFailed(error);
      throw error;
    }
  }

  /**
   * A start the manager stands behind failed: one nobody waits for, or one that brings back a
   * server an operation stopped. The server is wanted, so the start is retried, with a growing
   * pause. Not while the server container shuts down: once it is back, the boot decision applies.
   * A start by hand never comes here: its failure is the answer, and the server stays as it was.
   */
  private startFailed(error: unknown): void {
    if (this.run || this.runnerPhase === 'stopping') return;
    this.wanted = true;
    const delay = Math.min(this.timing.crashRestartMs * 2 ** this.failedStarts++, MAX_RETRY_MS);
    this.recover('start-failed', `Start failed: ${messageOf(error)}`, delay);
  }

  /**
   * The one recovery of a wanted server that is down, after a crash or a failed start: starts it
   * again after `delay`, or gives up once too many of either piled up. `what` names what happened;
   * the event of `type` adds what follows.
   */
  private recover(type: 'crashed' | 'start-failed', what: string, delay: number, data?: EventData): void {
    if (!this.countFailure()) {
      this.wanted = false;
      this.lastError = `${what}. Automatic start stopped after ${CRASH_LIMIT} failures within ${minutes(CRASH_WINDOW_MS)}`;
      this.options.record(type, this.lastError, data);
      return;
    }
    this.options.record(type, `${what}. Starting again in ${delay / 1000} s`, data);
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.startUnattended(), delay);
  }

  /** Counts a crash or a failed start; false once the limit is reached. */
  private countFailure(): boolean {
    const now = Date.now();
    this.failures = [...this.failures.filter((time) => now - time < CRASH_WINDOW_MS), now];
    return this.failures.length < CRASH_LIMIT;
  }

  /**
   * The server container is going down: shut the game down cleanly while it waits for that. An
   * operation in progress finishes first; a start in it fails, since the container refuses one now.
   */
  private onStopping(): void {
    // Once it is back, decide again as on boot.
    this.runnerPhase = 'stopping';
    clearTimeout(this.retryTimer);
    if (!this.run && !this.isBusy) return;
    this.log('The server container is shutting down');
    if (this.isBusy) this.shutdownPending = true;
    else this.shutDown();
  }

  private shutDown(): void {
    if (!this.run) return;
    this.exclusive(async () => {
      await this.doStop();
      this.options.record('stopped', 'Server stopped: the server container shut down');
    }).catch(() => {});
  }

  private async doStart(override?: UpdatePolicy): Promise<void> {
    if (this.run) return;
    if (this.runnerPhase === 'stopping') throw new HttpError(503, 'The server container is shutting down');
    if (!this.options.runner.reachable) throw new HttpError(503, 'The server container is not reachable');
    // This start reads everything changed so far; a change from here on is noted again.
    this.restartNeeded = false;
    const { serverDir, ports, steam, store } = this.options;
    const config = store.load();
    const { instance, content } = config;
    this.startedMods = startedMods(content);
    const allMods = [...content.mods, ...content.serverMods];

    // First of all, so a volume that logs have filled up gets room for the download and the config.
    try {
      const deleted = pruneLogs(serverDir, instance.keepLogs);
      if (deleted > 0) this.log(`Old logs deleted: ${deleted}`);
    } catch (error) {
      this.log(`Old logs not deleted: ${messageOf(error)}`);
    }

    await this.install(override ?? instance.updates, allMods);

    this.currentState = 'starting';
    this.setOperation('Applying config');
    // What this start brings to the server, told before the mirroring: after it every mirror is
    // current, so a retry of this start finds nothing to record again. Current mirrors stay as they are.
    const mirrors = allMods.map((mod) => mirrorOf(mod, steam.modDir(mod.id), serverDir));
    const folders = installMods(allMods, (id) => steam.modDir(id), serverDir, mirrors);
    for (const [mirror, done] of [['missing', 'installed'], ['outdated', 'updated']] as const) {
      const mods = allMods.filter((_, index) => mirrors[index] === mirror);
      if (mods.length === 0) continue;
      const titles = mods.map(modTitle).join(', ');
      this.options.record('updated', `${mods.length === 1 ? 'Mod' : 'Mods'} ${done}: ${titles}`, { mods: mods.map((mod) => mod.id) });
    }
    const problems = this.options.checkContent();
    const errors = problems.filter((finding) => finding.severity === 'error').length;
    if (problems.length > 0) this.log(`Config check: ${errors} errors, ${problems.length - errors} warnings. Details on the Overview.`);
    writeServerCfg(serverDir, config, ports.query, this.options.adminPassword());
    writeBattlEyeCfg(serverDir, ports.rcon, this.options.rconPassword);

    const split = content.mods.length;
    const args = launchArgs(ports.game, folders.slice(0, split), folders.slice(split), instance.launchArgs);
    this.log(`Starting server: ${args.join(' ')}`);
    const { startedAt } = await this.launch(args);
    this.begin(startedAt ?? new Date().toISOString());
    this.failedStarts = 0;
    // The exit of a server that died at once can arrive before the answer to the start.
    if (this.lastExit?.startedAt === this.run!.startedAt) this.onExit(this.lastExit);
  }

  /**
   * Asks the runner to start the game. When the answer got lost on the way, or the runner already runs
   * a game this manager does not know about, the runner's game is taken over instead.
   */
  private async launch(args: string[]): Promise<RunnerStatus> {
    try {
      return await this.options.runner.start(args);
    } catch (error) {
      const status = await this.options.runner.status().catch(() => null);
      if (!status?.running || status.stopping) throw error;
      this.log(`The server container runs the server (pid ${status.pid}) although the start request failed, taking it over`);
      return status;
    }
  }

  /** Supervises a server the runner has just started or already runs. It is wanted until it is stopped on purpose. */
  private begin(startedAt: string): void {
    const run = new Run(startedAt);
    this.run = run;
    this.wanted = true;
    // Joinable once RCon answers: the game opens it when it is ready for players.
    const { readyTimeoutMs, rconPollMs } = this.timing;
    const remaining = readyTimeoutMs - (Date.now() - Date.parse(startedAt));
    if (remaining > 0) {
      this.currentState = 'starting';
      this.setOperation('Waiting for the server to accept players');
      // The supervision is the manager's own work, also of a run a user started: what it records names nobody.
      run.readyTimer = unattended(() =>
        setTimeout(() => {
          this.log(`No RCon connection after ${minutes(readyTimeoutMs)}, counting the server as running`);
          this.markReady();
        }, remaining),
      );
    } else {
      this.currentState = 'running';
      this.setOperation(null);
    }
    unattended(() => {
      run.rconPoll = setInterval(() => void this.pollRcon(), rconPollMs);
      void this.pollRcon();
    });
  }

  /** Installs what the policy asks for, plus whatever is missing: the server itself and mods not downloaded yet. */
  private async install(policy: UpdatePolicy, mods: ModRef[]): Promise<void> {
    const { steam } = this.options;
    const installed = this.installed;
    const game = policy.game || !installed;
    const updated = mods.filter((mod) => policy.mods || !fs.existsSync(steam.modDir(mod.id)));
    const buildBefore = steam.installedBuild();

    if (game || updated.length > 0) {
      const what = [game && 'game', updated.length > 0 && plural(updated.length, 'mod')].filter(Boolean).join(' and ');
      this.currentState = 'updating';
      this.setOperation(`${installed ? 'Updating' : 'Installing'} ${what}`);
      const describe = steamProgress(updated.map((mod) => ({ id: mod.id, title: modTitle(mod) })));
      try {
        await steam.update({ game, modIds: updated.map((mod) => mod.id) }, { progress: (event) => this.setProgress(describe(event)) });
      } catch (error) {
        this.options.record('update-failed', `Update failed: ${messageOf(error)}`);
        // Without an installation there is nothing to start; otherwise run what is there.
        if (!this.installed) throw error;
      }
    }

    const build = steam.installedBuild();
    if (build && build !== buildBefore) {
      this.options.record('updated', buildBefore ? `Game updated to build ${build}` : `Game installed: build ${build}`, { build });
    }
  }

  /** Stops the game. When that fails and the game still runs, everything stays as it was. */
  private async doStop(): Promise<void> {
    const wanted = this.wanted;
    this.wanted = false;
    clearTimeout(this.retryTimer);
    const run = this.run;
    if (!run) return;

    const { currentState: state, operation } = this;
    this.currentState = 'stopping';
    this.setOperation('Stopping');
    this.log('Stopping server');
    // Resolves whether the signal was sent. A 409 means the server has just ended; its exit event is on the way.
    const signal = (name: StopSignal) =>
      this.options.runner.stop(name).then(
        () => true,
        (error) => {
          if (error instanceof HttpError && error.status === 409) return false;
          throw error;
        },
      );
    const { stopRepeatMs, killAfterMs, killWaitMs } = this.timing;

    /** A clean shutdown request reached the game */
    let asked = false;
    try {
      // Only clean requests, as long as the game may still be saving; a kill is the very last resort.
      asked = this.rcon.connected && (await this.rcon.command('#shutdown').then(() => true, () => false));
      // The exit closes RCon, which can fail the command although the shutdown worked.
      if (!asked && this.run === run) asked = await signal('SIGTERM');
      if (!(await within(run.exited, stopRepeatMs))) await signal('SIGTERM');
      if (!(await within(run.exited, killAfterMs - stopRepeatMs)) && (await signal('SIGKILL'))) {
        this.options.record('killed', `Server did not shut down within ${minutes(killAfterMs)} and was killed`);
      }
      if (!(await within(run.exited, killWaitMs))) throw new Error('The server did not stop');
    } catch (error) {
      if (this.run === run) {
        this.currentState = state;
        this.operation = operation;
        // Once asked to shut down, the game's exit is the stop, not a crash to recover from.
        this.wanted = wanted && !asked;
      }
      throw error;
    }
    this.currentState = 'stopped';
  }

  private markReady(): void {
    clearTimeout(this.run?.readyTimer);
    if (this.currentState !== 'starting') return;
    this.currentState = 'running';
    this.setOperation(null);
  }

  private onExit(exit: GameExit): void {
    const run = this.run;
    this.rcon.close();
    // The exit is the news now: a crash or a stop is recorded, not that it answers again.
    run?.end();
    this.run = undefined;
    this.options.tracker.clear();
    this.restartNeeded = false;
    this.startedMods = undefined;
    this.log(`Server exited (${exit.signal ?? `code ${exit.code}`})`);
    this.currentState = 'stopped';
    if (!this.isBusy) this.setOperation(null);
    for (const listener of this.exitListeners) listener();
    if (!this.wanted) return;

    const report = run && this.options.crashes.record(run.startedAt, exit);
    this.recover('crashed', 'Crashed', this.timing.crashRestartMs, report ? { report } : undefined);
  }

  private async pollRcon(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    const { rconHost, ports, rconPassword } = this.options;
    try {
      if (!this.rcon.connected) {
        await this.rcon.connect(rconHost, ports.rcon, rconPassword);
        if (this.run) this.run.rconError = null;
        this.log('RCon connected');
        this.markReady();
      }
      this.options.tracker.sync(parsePlayers(await this.rcon.command('players')));
    } catch (error) {
      const { run } = this;
      if (run && !this.rcon.connected) {
        // Once per run, and again when the reason changes: a wrong password shows up in the log.
        const reason = messageOf(error);
        if (reason !== run.rconError) this.log(`RCon not connected: ${reason}`);
        run.rconError = reason;
      }
    } finally {
      this.polling = false;
      this.checkResponding();
    }
  }

  /**
   * Notes whether a running server answers, after each poll: one that answered RCon in this run and
   * then lost it for `unresponsiveMs` does not respond. Recorded once when that begins and once when
   * it ends. Detection only: a frozen game is left to its own `-freezecheck` and the crash recovery.
   */
  private checkResponding(): void {
    const { run } = this;
    if (!run) return;
    if (this.rcon.connected) {
      run.rconSeen = true;
      run.rconLostAt = null;
      if (run.unresponsiveSince) {
        run.unresponsiveSince = null;
        this.options.record('responsive', 'Server responds again');
      }
      return;
    }
    // Before the first answer it is still starting; while it stops, RCon goes away on purpose.
    if (!run.rconSeen || this.currentState !== 'running' || run.unresponsiveSince) return;
    run.rconLostAt ??= Date.now();
    if (Date.now() - run.rconLostAt < this.timing.unresponsiveMs) return;
    run.unresponsiveSince = new Date(run.rconLostAt).toISOString();
    this.options.record('unresponsive', 'Server stopped responding');
  }
}
