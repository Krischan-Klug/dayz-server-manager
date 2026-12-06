import { HttpError } from '../errors.js';
import { every } from '../every.js';
import type { Announcer } from '../players/announcer.js';
import type { RestartOptions, RunStatus } from '../server/controller.js';
import type { StoppedWork } from '../server/downtime.js';
import { clock, messageOf } from '../shared/format.js';
import { reasonText } from '../shared/restart.js';
import type { InstanceConfig, ModUpdate, RestartPlan, RestartReason, ServerAction, Status, UpdateState } from '../shared/types.js';
import type { SteamCmd } from '../steam/steamcmd.js';
import { UpdateGuard } from './guard.js';
import { mergeReasons, RestartPlanner, type PlanSettings, type ServerView } from './plan.js';
import type { UpdateWatcher } from './updates.js';

const TICK_MS = 15_000;

/** What maintenance needs of the server controller. */
export interface MaintainedServer {
  readonly busy: boolean;
  runStatus(): RunStatus;
  start(): Promise<void>;
  stop(): Promise<void>;
  restart(options: RestartOptions): Promise<void>;
  watchExits(listener: () => void): void;
}

interface MaintenanceOptions {
  server: MaintainedServer;
  /** The world backup a planned restart takes while the game is stopped, when the settings ask for one */
  backup: () => StoppedWork;
  /** Sends the in-game warnings */
  announcer: Pick<Announcer, 'broadcast'>;
  watcher: UpdateWatcher;
  /** Downloads mod updates ahead of their restart, while the game keeps running */
  steam: Pick<SteamCmd, 'update'>;
  settings: () => InstanceConfig;
  log: (text: string) => void;
  now?: () => Date;
}

/**
 * The single owner of planned restarts: the fixed schedule, update restarts and manual ones.
 * They are merged into one plan, announced in game and carried out one at a time.
 */
export class Maintenance {
  private readonly now: () => Date;
  private readonly planner: RestartPlanner;
  private readonly guard = new UpdateGuard();
  private seenStart: string | null = null;
  /** [item, target] of the updates the last restart installs; they count as attempted once the server is back */
  private pending: [string, string][] = [];
  /** The mod download in progress: the reasons of the restart that waits for it and what aborts it; null while none runs */
  private download: { reasons: RestartReason[]; abort: AbortController } | null = null;
  /** Why the last tick failed, null after one that went through: logged once, not every tick */
  private pausedBy: string | null = null;

  constructor(private readonly options: MaintenanceOptions) {
    this.now = options.now ?? (() => new Date());
    this.planner = new RestartPlanner(this.now());
    // A download ahead belongs to the game that runs: once it is down, its start downloads what is left.
    options.server.watchExits(() => this.endDownload('because the server went down'));
  }

  /** Begins to follow the plan; returns what stops it. */
  start(): () => void {
    const tick = async () => {
      await this.tick();
      if (this.pausedBy !== null) this.options.log('Maintenance resumed');
      this.pausedBy = null;
    };
    return every(TICK_MS, tick, (error) => {
      const problem = messageOf(error);
      if (problem !== this.pausedBy) this.options.log(`Maintenance paused: ${problem}`);
      this.pausedBy = problem;
    });
  }

  status(): Pick<Status, 'restart' | 'updates'> {
    return { restart: this.plan(this.options.settings().restart), updates: this.updates() };
  }

  /** When the planned restart is, null without one. */
  nextRestart(): Date | null {
    const plan = this.plan(this.options.settings().restart);
    return plan && new Date(plan.at);
  }

  /** One look at the plan: says and does what is due. */
  async tick(): Promise<void> {
    const now = this.now();
    const settings = this.options.settings();
    this.noticeStart();
    if (this.options.watcher.due(now, settings.updates.checkMinutes)) void this.runCheck();
    for (const action of this.planner.tick(now, this.view(), settings.restart)) {
      if (action.type === 'say') await this.say(action.text);
      else await this.execute(action.reasons, settings);
    }
  }

  /** Start, stop or restart right away, as an operation by hand: see `manual`. */
  act(action: ServerAction): Promise<void> {
    const { server } = this.options;
    return this.manual(() => (action === 'restart' ? server.restart({ reason: 'manual restart' }) : server[action]()));
  }

  /**
   * Begins an operation by hand, such as a restore, which becomes the one running operation; the
   * promise is its outcome. Whoever calls has checked the request before: whatever is to refuse it
   * has done so by now, while nothing has changed. Throws at once while another operation runs,
   * the last refusal there is. Only an operation that begins drops whatever was planned and ends a
   * mod download ahead of a planned restart.
   */
  manual(operation: () => Promise<void>): Promise<void> {
    if (this.options.server.busy) throw new HttpError(409, 'Another operation is in progress');
    // An operation by hand begins now, whatever SteamCMD is at; a start it leads to downloads what is left.
    this.endDownload('for a manual operation');
    this.planner.reset(this.now());
    return operation();
  }

  /** A manual restart with countdown. */
  planManual(minutes: number): RestartPlan | null {
    if (!this.view().up) throw new HttpError(409, 'The server is not running');
    this.request([{ kind: 'manual' }], minutes);
    return this.plan(this.options.settings().restart);
  }

  /** Cancels the plan; its update targets and its scheduled time are skipped. */
  async cancel(): Promise<void> {
    const cancelled = this.planner.cancel(this.view(), this.options.settings().restart);
    if (!cancelled) throw new HttpError(409, 'No restart is planned');
    for (const [item, target] of this.targets(cancelled.plan.reasons)) this.guard.skip(item, target);
    this.options.log('Restart plan cancelled');
    if (cancelled.warned) await this.say('Server restart cancelled.');
  }

  /**
   * Begins a check for updates now, or joins the one that runs, and answers at once with
   * `checking` set: the check can wait for SteamCMD, behind a mod download for instance, and
   * plans what it finds when it is done, like a periodic one. Refused while an operation runs.
   */
  checkUpdates(): UpdateState {
    if (this.options.server.busy) throw new HttpError(409, 'The server is busy, check again once it is done');
    void this.runCheck();
    return this.updates();
  }

  /**
   * Plans a restart for every available update, whatever the settings say. Mod updates are
   * downloaded first; the plan follows once that is done.
   */
  applyUpdates(): void {
    if (!this.view().up) throw new HttpError(409, 'The server is not running');
    if (!this.planUpdates(true)) throw new HttpError(409, 'No updates available');
  }

  updates(): UpdateState {
    const state = this.options.watcher.state();
    const { game } = state;
    const hold = (item: string, target: string | null, failed: string, skipped: string) => {
      const why = target === null ? null : this.guard.hold(item, target);
      return why === 'skipped' ? skipped : why === 'failed' ? failed : null;
    };
    return {
      ...state,
      downloading: this.download !== null,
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

  private plan(settings: PlanSettings): RestartPlan | null {
    const plan = this.planner.current(this.view(), settings);
    return plan && { at: plan.at.toISOString(), reasons: plan.reasons };
  }

  /** The server as the planner sees it. A mod download ahead of a restart keeps it busy: the restart waits for it. */
  private view(): ServerView {
    const { server } = this.options;
    const status = server.runStatus();
    return {
      up: status.startedAt !== null && (status.state === 'starting' || status.state === 'running'),
      busy: server.busy || this.download !== null,
      startedAt: status.startedAt ? new Date(status.startedAt) : null,
      playersOnline: status.playersOnline,
    };
  }

  private request(reasons: RestartReason[], minutes: number): void {
    if (!this.planner.request(reasons, new Date(this.now().getTime() + minutes * 60_000))) return;
    const plan = this.planner.current(this.view(), this.options.settings().restart);
    if (plan) this.options.log(`Restart planned for ${clock(plan.at)}: ${reasonText(plan.reasons)}`);
  }

  /** Ends the mod download ahead, if one runs; `why` completes its line in the log. */
  private endDownload(why: string): void {
    this.download?.abort.abort(why);
    this.download = null;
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
    if (this.download) this.download.reasons = mergeReasons(this.download.reasons, reasons);
    else void this.prepare(reasons);
    return true;
  }

  /**
   * Downloads the mod updates among the reasons while the game keeps running (SteamCMD replaces
   * changed files, the game keeps the ones it linked), then requests the restart. Reasons that
   * join while it downloads are downloaded as well. Without anything to download, the restart is
   * requested at once. A failed download requests it as well: the restart downloads again and
   * reports a failure itself. A download ended for a manual operation or because the game went
   * down requests nothing and is no failure: what it left undone is found again by the next check,
   * or installed by the start that follows. Never rejects.
   */
  private async prepare(reasons: RestartReason[]): Promise<void> {
    const download = { reasons, abort: new AbortController() };
    const { signal } = download.abort;
    this.download = download;
    try {
      const { startedAt } = this.options.server.runStatus();
      const tried = new Set<string>();
      for (let mods = this.toDownload(download.reasons, tried); mods.length > 0; mods = this.toDownload(download.reasons, tried)) {
        const titles = mods.map((mod) => mod.title).join(', ');
        for (const mod of mods) tried.add(mod.id);
        this.options.log(`Downloading mod updates ahead of the restart: ${titles}`);
        try {
          await this.options.steam.update({ game: false, modIds: mods.map((mod) => mod.id) }, { signal });
          this.options.log(`Mod updates downloaded: ${titles}`);
        } catch (error) {
          if (!signal.aborted) this.options.log(`Mod update download failed, the restart tries again: ${messageOf(error)}`);
        }
        if (signal.aborted) {
          this.options.log(`Mod update download ended ${String(signal.reason)}: ${titles}`);
          return;
        }
        // A restart or stop in the meantime took care of the updates.
        if (this.options.server.runStatus().startedAt !== startedAt) return;
        this.options.watcher.refreshInstalled();
      }
      this.request(download.reasons, this.options.settings().updates.restartDelayMinutes);
    } catch (error) {
      this.options.log(`Update: ${messageOf(error)}`);
    } finally {
      // An aborted download is gone already, and the next one may have begun.
      if (this.download === download) this.download = null;
    }
  }

  /** Mods among the reasons to download ahead, except those tried already. One not downloaded at all arrives with the next start. */
  private toDownload(reasons: RestartReason[], tried: Set<string>): Omit<ModUpdate, 'held'>[] {
    const ids = new Set(reasons.flatMap((reason) => (reason.kind === 'mods' ? reason.mods.map(({ id }) => id) : [])));
    return this.options.watcher
      .state()
      .mods.filter((mod) => ids.has(mod.id) && !tried.has(mod.id) && mod.installedAt !== null && !mod.downloaded);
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
    const text = reasonText(reasons);
    this.options.log(`Restart: ${text}`);
    const { startedAt } = this.options.server.runStatus();
    this.pending = this.targets(reasons);
    try {
      await this.options.server.restart({ reason: text, work: settings.backup.onRestart ? this.options.backup() : undefined, update });
    } catch {
      // The controller reports its own errors.
    }
    // A restart that failed to stop the server never got to install anything: its updates may be planned again.
    if (this.options.server.runStatus().startedAt === startedAt) this.pending = [];
    else this.noticeStart();
  }

  /**
   * After each start: re-reads the installed versions, counts the updates of the restart before
   * as attempted and logs those that did not install. The Updates card shows them as held; the
   * event for a failed download comes from the controller.
   */
  private noticeStart(): void {
    const { startedAt } = this.options.server.runStatus();
    if (startedAt === this.seenStart) return;
    this.seenStart = startedAt;
    if (!startedAt) return;
    this.options.watcher.refreshInstalled();

    const attempted = this.pending;
    this.pending = [];
    for (const [item, target] of attempted) this.guard.attempt(item, target);
    const { game, mods } = this.options.watcher.state();
    const failed = mods.filter((mod) => mod.available && attempted.some(([item, target]) => item === mod.id && target === mod.latestAt));
    if (game.available && attempted.some(([item, target]) => item === 'game' && target === game.latest)) {
      this.options.log(`Update to build ${game.latest} did not install`);
    }
    if (failed.length > 0) this.options.log(`Mod update did not install: ${failed.map((mod) => mod.title).join(', ')}`);
  }

  private async say(text: string): Promise<void> {
    await this.options.announcer.broadcast(text).catch(() => {});
  }
}
