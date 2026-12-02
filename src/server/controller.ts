import fs from 'node:fs';
import path from 'node:path';
import { unattended } from '../actor.js';
import type { Backups } from '../backups.js';
import type { ModRef } from '../config/schema.js';
import type { ConfigStore } from '../config/store.js';
import type { CrashReports } from '../crashes.js';
import type { Ports } from '../env.js';
import { HttpError, messageOf } from '../errors.js';
import type { RecordEvent } from '../events.js';
import { pruneLogs } from '../logfiles.js';
import type { LogBus } from '../logs.js';
import type { PlayerTracker } from '../players/tracker.js';
import type { Finding, ServerState, Status } from '../shared/types.js';
import type { SteamCmd } from '../steam/steamcmd.js';
import { launchArgs, writeBattlEyeCfg, writeServerCfg } from './cfg.js';
import type { HostExit, HostStatus, ProcessHost, StopSignal } from './host.js';
import { installMods } from './mods.js';
import { parsePlayers, RconClient } from './rcon.js';

const TIMING = {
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
  backup: boolean;
  /** Overrides the update settings for this one restart */
  update?: UpdatePolicy;
}

export type ServerSteam = Pick<SteamCmd, 'configured' | 'modDir' | 'update' | 'installedBuild' | 'installedMods' | 'modChangedSince'>;

export interface WhileStoppedOptions {
  /** Start the game again also when `task` fails: for work that changes nothing on the server, like a backup */
  startOnFailure?: boolean;
}

/** Runs work that needs the game stopped. */
export interface Downtime {
  /**
   * One exclusive operation: stops the game cleanly when it runs, runs `task`, and starts the
   * game again when it ran and `task` succeeded (or failed, with `startOnFailure`). A failure of
   * `task` is the outcome either way.
   */
  whileStopped(activity: string, task: () => Promise<void>, options?: WhileStoppedOptions): Promise<void>;
  /**
   * Whether the game last ended on its own, with an exit code; false when a signal ended it (a
   * kill or a crash), so the world on disk may be half-written. True when no end is known.
   */
  readonly cleanEnd: boolean;
}

export interface ControllerOptions {
  serverDir: string;
  ports: Ports;
  /** Where RCon reaches the game: the host name of the server container */
  rconHost: string;
  rconPassword: string;
  /** In-game admin password, asked for at every start; empty turns #login off */
  adminPassword: () => string;
  /** Runs the game process */
  host: ProcessHost;
  store: ConfigStore;
  steam: ServerSteam;
  backups: Pick<Backups, 'create'>;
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

/** A game process the host runs for this manager. */
interface Run {
  /** From the host's clock, like the times of its exits */
  startedAt: string;
  exited: Promise<void>;
  end: () => void;
}

function newRun(startedAt: string): Run {
  let end = () => {};
  const exited = new Promise<void>((resolve) => (end = resolve));
  return { startedAt, exited, end };
}

/** Resolves true when `promise` settles within `ms`. */
const within = (promise: Promise<unknown>, ms: number) =>
  Promise.race([promise.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms))]);

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * Controls the DayZ server: install/update, start, stop, crash recovery and RCon. The process
 * itself runs in the process host, so it outlives the manager; a new manager takes it over.
 * Operations never overlap; a second one is rejected while one is running.
 *
 * While the server is wanted (it was started and not stopped on purpose), a crash or a failed
 * start nobody waits for is retried, until too many failures pile up within ten minutes.
 */
export class ServerController implements Downtime {
  state: ServerState = 'stopped';
  busy = false;
  activity: string | null = null;

  private readonly rcon = new RconClient();
  private run?: Run;
  /** When the last run this manager knows of started, kept after its exit for the next start's install */
  private lastStartedAt: string | null = null;
  private lastExit?: HostExit;
  private wanted = false;
  /** Whether the boot decision (take over or auto-start) was made with the current host */
  private booted = false;
  /** The host announced its shutdown and has not come back since */
  private hostStopping = false;
  /** The host announced its shutdown while an operation ran: stop the game once it is done */
  private shutdownPending = false;
  private lastError: string | null = null;
  private restartNeeded = false;
  private rconPoll?: NodeJS.Timeout;
  private polling = false;
  /** Why RCon did not connect during this run, as last logged */
  private rconError: string | null = null;
  /** RCon has answered during this run: from then on a lost connection means the game does not respond */
  private rconSeen = false;
  /** When the poll first found RCon lost after it had answered */
  private rconLostAt: number | null = null;
  private unresponsiveSince: string | null = null;
  private readyTimer?: NodeJS.Timeout;
  private retryTimer?: NodeJS.Timeout;
  /** Failed starts in a row, for the backoff */
  private failedStarts = 0;
  /** Times of crashes and failed unattended starts */
  private failures: number[] = [];

  private readonly timing: typeof TIMING;

  constructor(private readonly options: ControllerOptions) {
    this.timing = { ...TIMING, ...options.timing };
    this.rcon.onMessage = (text) => options.tracker.message(text);
  }

  get installed(): boolean {
    return fs.existsSync(path.join(this.options.serverDir, 'DayZServer'));
  }

  get cleanEnd(): boolean {
    // A clean shutdown, through RCon or SIGTERM, ends with an exit code (255).
    return !this.lastExit?.signal;
  }

  status(): Omit<Status, 'name' | 'maxPlayers' | 'mission' | 'restart' | 'updates'> {
    return {
      state: this.state,
      activity: this.activity,
      busy: this.busy,
      installed: this.installed,
      steamConfigured: this.options.steam.configured,
      runnerConnected: this.options.host.reachable,
      rconConnected: this.rcon.connected,
      unresponsiveSince: this.unresponsiveSince,
      startedAt: this.run?.startedAt ?? null,
      lastError: this.lastError,
      restartNeeded: this.restartNeeded,
      players: this.rcon.connected ? this.options.tracker.list() : [],
    };
  }

  /**
   * Notes a change that only the next start applies: content, config files, economy files and the
   * settings written into serverDZ.cfg. A server that is down picks it up anyway.
   */
  markRestartNeeded(): void {
    if (this.run || this.busy) this.restartNeeded = true;
  }

  /**
   * Follows the process host. Once it is reachable, a running server is taken over; otherwise
   * the server is started when the settings ask for it.
   */
  attach(): void {
    this.options.host.watch({
      connected: (status) => this.onConnected(status),
      disconnected: (reason) => this.log(`Server container not reachable: ${reason}`),
      line: (text, at) => this.options.log.push('server', text, at),
      exit: (exit) => {
        this.lastExit = exit;
        if (this.run && exit.at >= this.run.startedAt) this.onExit(exit);
      },
      stopping: () => this.onStopping(),
    });
  }

  /** Lets go of the server for a manager shutdown. The server keeps running. */
  detach(): void {
    this.options.host.close();
    clearInterval(this.rconPoll);
    clearTimeout(this.readyTimer);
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

  restart(options: RestartOptions): Promise<void> {
    return this.exclusive(async () => {
      await this.doStop();
      if (options.backup) {
        this.activity = 'Creating backup';
        // A failed backup must not keep the server down.
        await this.options.backups
          .create('restart', this.cleanEnd)
          .catch((error) => this.log(`Backup skipped: ${messageOf(error)}`));
      }
      await this.startAgain(options.update);
    });
  }

  whileStopped(activity: string, task: () => Promise<void>, { startOnFailure = false }: WhileStoppedOptions = {}): Promise<void> {
    return this.exclusive(async () => {
      const wasRunning = Boolean(this.run);
      await this.doStop();
      this.activity = activity;
      try {
        await task();
      } catch (error) {
        // The task's error stays the outcome; a failed start is retried and recorded by startAgain.
        if (wasRunning && startOnFailure) await this.startAgain().catch(() => {});
        throw error;
      }
      if (wasRunning) await this.startAgain();
    });
  }

  async command(command: string): Promise<string> {
    if (!this.rcon.connected) throw new HttpError(409, this.run ? 'RCon is not connected yet, try again in a moment' : 'The server is not running');
    return this.rcon.command(command);
  }

  private log(text: string): void {
    this.options.log.push('manager', text);
  }

  private async exclusive(operation: () => Promise<void>): Promise<void> {
    if (this.busy) throw new HttpError(409, 'Another operation is in progress');
    this.busy = true;
    this.lastError = null;
    try {
      await operation();
    } catch (error) {
      this.lastError = messageOf(error);
      this.log(`Error: ${this.lastError}`);
      throw error;
    } finally {
      if (!this.run) this.state = 'stopped';
      if (this.state !== 'starting') this.activity = null;
      this.busy = false;
      if (this.shutdownPending) {
        this.shutdownPending = false;
        this.shutDown();
      }
    }
  }

  private onConnected(status: HostStatus): void {
    this.log('Connected to the server container');
    this.hostStopping = status.stopping;
    // The host keeps the last exit, so how the game ended survives a manager restart.
    if (status.exit) this.lastExit = status.exit;
    if (status.running && !this.run && !this.busy) {
      this.wanted = true;
      this.log(`Server is already running (pid ${status.pid}), taking it over`);
      this.begin(status.startedAt ?? new Date().toISOString());
    } else if (!status.running && this.run) {
      // It ended while the connection was down.
      this.onExit(status.exit ?? { code: null, signal: null, at: new Date().toISOString() });
    }
    if (this.booted || status.stopping) return;
    this.booted = true;
    if (!status.running) this.autoStart();
  }

  /** Starts on boot when it can work: either the server is installed or Steam can install it. */
  private autoStart(): void {
    try {
      if (this.options.store.load().instance.autoStart && (this.installed || this.options.steam.configured)) {
        this.wanted = true;
        this.startUnattended();
      } else if (!this.installed) {
        this.log('Server is not installed. Add a Steam account in the UI to install it.');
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
      if (this.busy) {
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
   * A start of a wanted server failed: retried with a growing pause, counting toward the crash
   * limit. Not while the server container shuts down: once it is back, the boot decision applies.
   */
  private startFailed(error: unknown): void {
    if (!this.wanted || this.run || this.hostStopping) return;
    const reason = messageOf(error);
    if (!this.countFailure()) {
      this.wanted = false;
      this.lastError = `Start failed: ${reason}. Automatic start stopped after ${CRASH_LIMIT} failures within 10 minutes.`;
      this.options.record('start-failed', `Automatic start stopped after ${CRASH_LIMIT} failures within 10 minutes: ${reason}`);
      return;
    }
    const delay = Math.min(this.timing.crashRestartMs * 2 ** this.failedStarts++, MAX_RETRY_MS);
    this.options.record('start-failed', `Start failed: ${reason}. Retrying in ${delay / 1000} s`);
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
    this.booted = false;
    this.hostStopping = true;
    clearTimeout(this.retryTimer);
    if (!this.run && !this.busy) return;
    this.log('The server container is shutting down');
    if (this.busy) this.shutdownPending = true;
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
    if (this.hostStopping) throw new HttpError(503, 'The server container is shutting down');
    this.wanted = true;
    if (!this.options.host.reachable) throw new HttpError(503, 'The server container is not reachable');
    // This start reads everything changed so far; a change from here on is noted again.
    this.restartNeeded = false;
    const { serverDir, ports, steam, store } = this.options;
    const config = store.load();
    const { instance, content } = config;
    const allMods = [...content.mods, ...content.serverMods];

    // First of all, so a volume that logs have filled up gets room for the download and the config.
    try {
      const deleted = pruneLogs(serverDir, instance.keepLogs);
      if (deleted > 0) this.log(`Old logs deleted: ${deleted}`);
    } catch (error) {
      this.log(`Old logs not deleted: ${messageOf(error)}`);
    }

    await this.install(override ?? instance.updates, allMods);

    this.state = 'starting';
    this.activity = 'Applying config';
    const folders = installMods(allMods, (id) => steam.modDir(id), serverDir);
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
    if (this.lastExit && this.lastExit.at >= this.run!.startedAt) this.onExit(this.lastExit);
  }

  /**
   * Asks the host to start the game. When the answer got lost on the way, or the host already runs
   * a game this manager does not know about, the host's game is taken over instead.
   */
  private async launch(args: string[]): Promise<HostStatus> {
    try {
      return await this.options.host.start(args);
    } catch (error) {
      const status = await this.options.host.status().catch(() => null);
      if (!status?.running || status.stopping) throw error;
      this.log(`The server container runs the server (pid ${status.pid}) although the start request failed, taking it over`);
      return status;
    }
  }

  /** Supervises a server the host has just started or already runs. */
  private begin(startedAt: string): void {
    this.run = newRun(startedAt);
    this.lastStartedAt = startedAt;
    this.rconError = null;
    this.rconSeen = false;
    this.rconLostAt = null;
    this.unresponsiveSince = null;
    // Joinable once RCon answers: the game opens it when it is ready for players.
    const remaining = this.timing.readyTimeoutMs - (Date.now() - Date.parse(startedAt));
    if (remaining > 0) {
      this.state = 'starting';
      this.activity = 'Waiting for the server to accept players';
      this.readyTimer = setTimeout(() => {
        this.log('No RCon connection after 3 minutes, counting the server as running');
        this.markReady();
      }, remaining);
    } else {
      this.state = 'running';
      this.activity = null;
    }
    this.rconPoll = setInterval(() => void this.pollRcon(), this.timing.rconPollMs);
    void this.pollRcon();
  }

  /** Installs what the policy asks for, plus whatever is missing: the server itself and mods not downloaded yet. */
  private async install(policy: UpdatePolicy, mods: ModRef[]): Promise<void> {
    const { steam } = this.options;
    const installed = this.installed;
    const game = policy.game || !installed;
    const updated = mods.filter((mod) => policy.mods || !fs.existsSync(steam.modDir(mod.id)));
    // Mod updates downloaded ahead while the previous run went on: this start loads them.
    const previous = this.lastStartedAt;
    const ahead = previous === null ? [] : mods.filter((mod) => steam.modChangedSince(mod.id, new Date(previous)));
    const buildBefore = steam.installedBuild();
    const modsBefore = steam.installedMods();

    if (game || updated.length > 0) {
      const what = [game && 'game', updated.length > 0 && plural(updated.length, 'mod')].filter(Boolean).join(' and ');
      this.state = 'updating';
      this.activity = `${installed ? 'Updating' : 'Installing'} ${what}`;
      try {
        await steam.update({ game, modIds: updated.map((mod) => mod.id) }, (step) => (this.activity = step));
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
    const modsAfter = steam.installedMods();
    const changed = mods.filter(
      (mod) => ahead.includes(mod) || (modsAfter.has(mod.id) && modsAfter.get(mod.id) !== modsBefore.get(mod.id)),
    );
    if (changed.length > 0) {
      const titles = changed.map((mod) => mod.title ?? mod.name).join(', ');
      this.options.record('updated', `${changed.length === 1 ? 'Mod' : 'Mods'} updated: ${titles}`, { mods: changed.map((mod) => mod.id) });
    }
  }

  /** Stops the game. When that fails and the game still runs, everything stays as it was. */
  private async doStop(): Promise<void> {
    const wanted = this.wanted;
    this.wanted = false;
    clearTimeout(this.retryTimer);
    const run = this.run;
    if (!run) return;

    const { state, activity } = this;
    this.state = 'stopping';
    this.activity = 'Stopping';
    this.log('Stopping server');
    // Resolves whether the signal was sent. A 409 means the server has just ended; its exit event is on the way.
    const signal = (name: StopSignal) =>
      this.options.host.stop(name).then(
        () => true,
        (error) => {
          if (error instanceof HttpError && error.status === 409) return false;
          throw error;
        },
      );
    const { stopRepeatMs, killAfterMs, killWaitMs } = this.timing;

    try {
      // Only clean requests, as long as the game may still be saving; a kill is the very last resort.
      const asked = this.rcon.connected && (await this.rcon.command('#shutdown').then(() => true, () => false));
      // The exit closes RCon, which can fail the command although the shutdown worked.
      if (!asked && this.run === run) await signal('SIGTERM');
      if (!(await within(run.exited, stopRepeatMs))) await signal('SIGTERM');
      if (!(await within(run.exited, killAfterMs - stopRepeatMs)) && (await signal('SIGKILL'))) {
        this.options.record('killed', `Server did not shut down within ${plural(Math.round(killAfterMs / 60_000), 'minute')} and was killed`);
      }
      if (!(await within(run.exited, killWaitMs))) throw new Error('The server did not stop');
    } catch (error) {
      if (this.run === run) {
        this.state = state;
        this.activity = activity;
        this.wanted = wanted;
      }
      throw error;
    }
    this.state = 'stopped';
  }

  private markReady(): void {
    clearTimeout(this.readyTimer);
    if (this.state !== 'starting') return;
    this.state = 'running';
    this.activity = null;
  }

  private onExit(exit: HostExit): void {
    const run = this.run;
    clearInterval(this.rconPoll);
    clearTimeout(this.readyTimer);
    this.rcon.close();
    run?.end();
    this.run = undefined;
    // The exit is the news now: a crash or a stop is recorded, not that it answers again.
    this.unresponsiveSince = null;
    this.options.tracker.clear();
    this.restartNeeded = false;
    this.log(`Server exited (${exit.signal ?? `code ${exit.code}`})`);
    this.state = 'stopped';
    if (!this.busy) this.activity = null;
    if (!this.wanted) return;

    const report = run && this.options.crashes.record(run.startedAt, exit);
    const data = report ? { report } : undefined;
    if (!this.countFailure()) {
      this.wanted = false;
      this.lastError = `Server crashed ${CRASH_LIMIT} times within 10 minutes, automatic restart stopped`;
      this.options.record('crashed', `Automatic restart stopped after ${CRASH_LIMIT} crashes`, data);
      return;
    }
    this.options.record('crashed', `Crashed, restarting in ${this.timing.crashRestartMs / 1000} s`, data);
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.startUnattended(), this.timing.crashRestartMs);
  }

  private async pollRcon(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    const { rconHost, ports, rconPassword } = this.options;
    try {
      if (!this.rcon.connected) {
        await this.rcon.connect(rconHost, ports.rcon, rconPassword);
        this.rconError = null;
        this.log('RCon connected');
        this.markReady();
      }
      this.options.tracker.sync(parsePlayers(await this.rcon.command('players')));
    } catch (error) {
      if (!this.rcon.connected) {
        // Once per run, and again when the reason changes: a wrong password shows up in the log.
        const reason = messageOf(error);
        if (this.run && reason !== this.rconError) this.log(`RCon not connected: ${reason}`);
        this.rconError = reason;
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
    if (!this.run) return;
    if (this.rcon.connected) {
      this.rconSeen = true;
      this.rconLostAt = null;
      if (this.unresponsiveSince) {
        this.unresponsiveSince = null;
        this.options.record('responsive', 'Server responds again');
      }
      return;
    }
    // Before the first answer it is still starting; while it stops, RCon goes away on purpose.
    if (!this.rconSeen || this.state !== 'running' || this.unresponsiveSince) return;
    this.rconLostAt ??= Date.now();
    if (Date.now() - this.rconLostAt < this.timing.unresponsiveMs) return;
    this.unresponsiveSince = new Date(this.rconLostAt).toISOString();
    this.options.record('unresponsive', 'Server stopped responding');
  }
}
