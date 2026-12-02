import type { InstanceConfig } from '../config/schema.js';
import { HttpError, messageOf } from '../errors.js';
import type { RecordEvent } from '../events.js';
import type { Announcer } from '../players/announcer.js';
import type { RestartOptions } from '../server/controller.js';
import { reasonText } from '../shared/restart.js';
import type { RestartPlan, RestartReason, ServerAction, Status, UpdateState } from '../shared/types.js';
import type { SteamCmd } from '../steam/steamcmd.js';
import { UpdateGuard } from './guard.js';
import { mergeReasons, RestartPlanner, type ServerView } from './plan.js';
import type { UpdateWatcher } from './updates.js';

const TICK_MS = 15_000;

/** What maintenance needs of the server controller. */
export interface MaintainedServer {
  readonly busy: boolean;
  status(): Pick<Status, 'state' | 'startedAt' | 'players' | 'rconConnected'>;
  start(): Promise<void>;
  stop(): Promise<void>;
  restart(options: RestartOptions): Promise<void>;
}

export interface MaintenanceOptions {
  server: MaintainedServer;
  /** Sends the in-game warnings */
  announcer: Pick<Announcer, 'broadcast'>;
  watcher: UpdateWatcher;
  /** Downloads mod updates ahead of their restart, while the game keeps running */
  steam: Pick<SteamCmd, 'update'>;
  settings: () => InstanceConfig;
  log: (text: string) => void;
  record: RecordEvent;
  now?: () => Date;
}

const clock = (date: Date) => date.toTimeString().slice(0, 5);

/**
 * The single owner of planned restarts: the fixed schedule, update restarts and manual ones.
 * They are merged into one plan, announced in game and carried out one at a time.
 */
export class Maintenance {
  private readonly now: () => Date;
  private readonly planner: RestartPlanner;
  private readonly guard = new UpdateGuard();
  private timer?: NodeJS.Timeout;
  private ticking = false;
  private seenStart: string | null = null;
  /** Update targets of the last restart, checked once the server is back */
  private attempted: RestartReason[] = [];
  /** Reasons of the restart that waits for the mod download in progress, null while none runs */
  private downloading: RestartReason[] | null = null;

  constructor(private readonly options: MaintenanceOptions) {
    this.now = options.now ?? (() => new Date());
    this.planner = new RestartPlanner(this.now());
  }

  start(): void {
    this.timer = setInterval(() => void this.tick().catch((error) => this.options.log(messageOf(error))), TICK_MS);
  }

  stop(): void {
    clearInterval(this.timer);
  }

  status(): Pick<Status, 'restart' | 'updates'> {
    return { restart: this.plan(), updates: this.updates() };
  }

  /** When the planned restart is, null without one. */
  nextRestart(): Date | null {
    const plan = this.plan();
    return plan && new Date(plan.at);
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const now = this.now();
      const settings = this.options.settings();
      this.noticeStart();
      if (this.options.watcher.due(now, settings.updates.checkMinutes)) void this.runCheck();
      for (const action of this.planner.tick(now, this.view(), settings.restart)) {
        if (action.type === 'say') await this.say(action.text);
        else await this.execute(action.reasons, settings);
      }
    } finally {
      this.ticking = false;
    }
  }

  /** Start, stop or restart right away. Whatever was planned is dropped. */
  async act(action: ServerAction): Promise<void> {
    await this.manual(async () => {
      if (action !== 'restart') return this.options.server[action]();
      await this.options.server.restart({ backup: false });
      this.options.record('restarted', 'Restarted: manual restart');
    });
  }

  /**
   * Starts a manual server operation, such as a restore; whatever was planned is dropped. Throws
   * at once when the server is busy or the operation refuses to start.
   */
  manual(operation: () => Promise<void>): Promise<void> {
    if (this.options.server.busy) throw new HttpError(409, 'Another operation is in progress');
    this.planner.reset(this.now());
    return operation();
  }

  /** A manual restart with countdown. */
  planManual(minutes: number): RestartPlan | null {
    if (!this.view().up) throw new HttpError(409, 'The server is not running');
    this.request([{ kind: 'manual' }], minutes);
    return this.plan();
  }

  /** Cancels the plan; its update targets and its scheduled time are skipped. */
  async cancel(): Promise<void> {
    const cancelled = this.planner.cancel(this.view(), this.options.settings().restart);
    if (!cancelled) throw new HttpError(409, 'No restart is planned');
    for (const [item, target] of this.targets(cancelled.plan.reasons)) this.guard.skip(item, target);
    this.options.log('Restart plan cancelled');
    if (cancelled.warned) await this.say('Server restart cancelled.');
  }

  async checkUpdates(): Promise<UpdateState> {
    if (!(await this.options.watcher.check())) throw new HttpError(409, 'The server is busy, check again once it is done');
    this.planUpdates(false);
    return this.updates();
  }

  /**
   * Plans a restart for every available update, whatever the settings say. Mod updates are
   * downloaded first; the plan follows once that is done.
   */
  applyUpdates(): UpdateState {
    if (!this.view().up) throw new HttpError(409, 'The server is not running');
    if (!this.planUpdates(true)) throw new HttpError(409, 'No updates available');
    return this.updates();
  }

  updates(): UpdateState {
    const state = this.options.watcher.state();
    const { game } = state;
    // A restart that is still under way has not failed: its updates count once the server is back.
    const underWay = this.attempted.length > 0;
    const hold = (item: string, target: string | null, failed: string, skipped: string) => {
      const why = target === null ? null : this.guard.hold(item, target);
      return why === 'skipped' ? skipped : why === 'failed' && !underWay ? failed : null;
    };
    return {
      ...state,
      downloading: this.downloading !== null,
      game: {
        ...game,
        held: game.available ? hold('game', game.latest, `Update to build ${game.latest} did not install`, 'Skipped until a newer build') : null,
      },
      mods: state.mods.map((mod) => ({
        ...mod,
        held: mod.available ? hold(mod.id, mod.latestAt, 'Update did not install', 'Skipped until a newer version') : null,
      })),
    };
  }

  private plan(): RestartPlan | null {
    try {
      const plan = this.planner.current(this.view(), this.options.settings().restart);
      return plan && { at: plan.at.toISOString(), reasons: plan.reasons };
    } catch {
      return null;
    }
  }

  private view(): ServerView {
    const { server } = this.options;
    const status = server.status();
    return {
      up: status.startedAt !== null && (status.state === 'starting' || status.state === 'running'),
      busy: server.busy,
      startedAt: status.startedAt ? new Date(status.startedAt) : null,
      playersOnline: status.rconConnected ? status.players.length : null,
    };
  }

  private request(reasons: RestartReason[], minutes: number): void {
    if (!this.planner.request(reasons, new Date(this.now().getTime() + minutes * 60_000))) return;
    const plan = this.planner.current(this.view(), this.options.settings().restart);
    if (plan) this.options.log(`Restart planned for ${clock(plan.at)}: ${reasonText(plan.reasons)}`);
  }

  private runCheck(): Promise<void> {
    return this.options.watcher
      .check()
      .then((ran) => {
        if (ran) this.planUpdates(false);
      })
      .catch((error) => this.options.log(`Update check: ${messageOf(error)}`));
  }

  /**
   * Requests a restart for the available updates: those enabled in the settings and not held,
   * or all of them when asked explicitly. Mod updates are downloaded before, see `prepare`.
   * Returns whether there was anything.
   */
  private planUpdates(explicit: boolean): boolean {
    if (!this.view().up) return false;
    const settings = this.options.settings().updates;
    const { game, mods } = this.options.watcher.state();
    const wanted = (enabled: boolean, item: string, target: string | null) =>
      target !== null && (explicit || (enabled && !this.guard.hold(item, target)));

    const reasons: RestartReason[] = [];
    if (game.available && wanted(settings.game, 'game', game.latest)) reasons.push({ kind: 'game', build: game.latest! });
    // A mod that is not downloaded yet arrives with the next start; it plans no restart on its own.
    const updated = mods.filter(
      (mod) => mod.available && (explicit || mod.installedAt !== null) && wanted(settings.mods, mod.id, mod.latestAt),
    );
    if (updated.length > 0) reasons.push({ kind: 'mods', mods: updated.map(({ id, title }) => ({ id, title })) });
    if (reasons.length === 0) return false;

    if (explicit) for (const [item] of this.targets(reasons)) this.guard.release(item);
    // The download in progress takes these reasons along into its restart.
    if (this.downloading) this.downloading = mergeReasons(this.downloading, reasons);
    else void this.prepare(reasons).catch((error) => this.options.log(`Update: ${messageOf(error)}`));
    return true;
  }

  /**
   * Downloads the mod updates among the reasons while the game keeps running (SteamCMD replaces
   * changed files, the game keeps the ones it linked), then requests the restart. Without anything
   * to download, the restart is requested at once. A failed download requests it as well: the
   * restart downloads again and reports a failure itself.
   */
  private async prepare(reasons: RestartReason[]): Promise<void> {
    const ids = new Set(reasons.flatMap((reason) => (reason.kind === 'mods' ? reason.mods.map(({ id }) => id) : [])));
    // A mod that is not downloaded at all arrives with the next start.
    const mods = this.options.watcher.state().mods.filter((mod) => ids.has(mod.id) && mod.installedAt !== null && !mod.downloaded);
    if (mods.length > 0) {
      const { startedAt } = this.options.server.status();
      const titles = mods.map((mod) => mod.title).join(', ');
      this.downloading = reasons;
      this.options.log(`Downloading mod updates ahead of the restart: ${titles}`);
      try {
        await this.options.steam.update({ game: false, modIds: mods.map((mod) => mod.id) });
        this.options.log(`Mod updates downloaded, planning the restart: ${titles}`);
      } catch (error) {
        this.options.log(`Mod update download failed, the restart tries again: ${messageOf(error)}`);
      }
      reasons = this.downloading ?? reasons;
      this.downloading = null;
      // A restart or stop in the meantime took care of the updates.
      if (this.options.server.status().startedAt !== startedAt) return;
      this.options.watcher.refreshInstalled();
    }
    this.request(reasons, this.options.settings().updates.restartDelayMinutes);
  }

  /** The update targets named in the reasons: [item, target] for the game and each mod. */
  private targets(reasons: RestartReason[]): [string, string][] {
    const { mods } = this.options.watcher.state();
    return reasons.flatMap((reason): [string, string][] => {
      if (reason.kind === 'game') return [['game', reason.build]];
      if (reason.kind !== 'mods') return [];
      return reason.mods.flatMap(({ id }): [string, string][] => {
        const latestAt = mods.find((mod) => mod.id === id)?.latestAt;
        return latestAt ? [[id, latestAt]] : [];
      });
    });
  }

  private async execute(reasons: RestartReason[], settings: InstanceConfig): Promise<void> {
    const named = (kind: RestartReason['kind']) => reasons.some((reason) => reason.kind === kind);
    const update = { game: settings.updates.game || named('game'), mods: settings.updates.mods || named('mods') };
    const targets = this.targets(reasons);
    for (const [item, target] of targets) this.guard.attempt(item, target);
    this.attempted = reasons;
    const text = reasonText(reasons);
    this.options.log(`Restart: ${text}`);
    const startedAt = this.options.server.status().startedAt;
    try {
      await this.options.server.restart({ backup: settings.backup.onRestart, update });
      this.options.record('restarted', `Restarted: ${text}`);
    } catch {
      // The controller reports its own errors. A restart that failed to stop the server never got
      // to install anything: its updates may be planned again.
      if (startedAt !== null && this.options.server.status().startedAt === startedAt) {
        for (const [item] of targets) this.guard.release(item);
        this.attempted = [];
      }
    }
  }

  /**
   * After each start: re-reads the installed versions and logs updates that did not install. The
   * Updates card shows them as held; the event for a failed download comes from the controller.
   */
  private noticeStart(): void {
    const { startedAt } = this.options.server.status();
    if (startedAt === this.seenStart) return;
    this.seenStart = startedAt;
    if (!startedAt) return;
    this.options.watcher.refreshInstalled();

    const attempted = this.attempted;
    this.attempted = [];
    const { game, mods } = this.updates();
    for (const reason of attempted) {
      if (reason.kind === 'game' && game.held && game.latest === reason.build) this.options.log(game.held);
      if (reason.kind !== 'mods') continue;
      const failed = mods.filter((mod) => mod.held && reason.mods.some(({ id }) => id === mod.id));
      if (failed.length > 0) this.options.log(`Mod update did not install: ${failed.map((mod) => mod.title).join(', ')}`);
    }
  }

  private async say(text: string): Promise<void> {
    await this.options.announcer.broadcast(text).catch(() => {});
  }
}
