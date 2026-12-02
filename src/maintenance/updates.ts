import type { ModRef } from '../config/schema.js';
import { messageOf } from '../errors.js';
import type { GameUpdate, ModUpdate, UpdateState } from '../shared/types.js';
import type { SteamCmd } from '../steam/steamcmd.js';

/** The first check runs this long after the manager starts. */
const FIRST_CHECK_DELAY_MS = 30_000;

/** Update state without the hold reasons and the download, which the maintenance runner adds. */
export type WatchedUpdates = Omit<UpdateState, 'game' | 'mods' | 'downloading'> & {
  game: Omit<GameUpdate, 'held'>;
  mods: Omit<ModUpdate, 'held'>[];
};

export interface WatcherOptions {
  steam: Pick<SteamCmd, 'latestBuild' | 'installedBuild' | 'installedMods' | 'modChangedSince'>;
  workshop: { details(ids: string[]): Promise<Map<string, { title: string; timeUpdated: number }>> };
  /** The mods of the content, in load order */
  mods: () => ModRef[];
  /** When the running game was started, null while it is not running */
  startedAt: () => string | null;
  /** No check while the server is being updated or restarted */
  busy: () => boolean;
  log: (text: string) => void;
  now?: () => Date;
}

const iso = (seconds: number | undefined) => (seconds === undefined ? null : new Date(seconds * 1000).toISOString());

/** Compares installed game and mod versions with the latest ones on Steam. Errors end up in the state, never thrown. */
export class UpdateWatcher {
  private readonly now: () => Date;
  private readonly firstCheckAt: Date;
  private modList: ModRef[] = [];
  private installedBuild: string | null = null;
  private installedMods = new Map<string, number>();
  /** Mods whose files on disk changed since the running game started: it still runs the version before */
  private notLoaded = new Set<string>();
  private latestBuild: string | null = null;
  private latestMods = new Map<string, { title: string; timeUpdated: number }>();
  private checkedAt: Date | null = null;
  private error: string | null = null;
  private running: Promise<boolean> | null = null;

  constructor(private readonly options: WatcherOptions) {
    this.now = options.now ?? (() => new Date());
    this.firstCheckAt = new Date(this.now().getTime() + FIRST_CHECK_DELAY_MS);
    this.refreshInstalled();
  }

  state(): WatchedUpdates {
    return {
      checkedAt: this.checkedAt?.toISOString() ?? null,
      checking: this.running !== null,
      error: this.error,
      game: {
        installed: this.installedBuild,
        latest: this.latestBuild,
        available: this.latestBuild !== null && this.latestBuild !== this.installedBuild,
      },
      mods: this.modList.map((mod) => {
        const latest = this.latestMods.get(mod.id);
        const installedAt = iso(this.installedMods.get(mod.id));
        const latestAt = iso(latest?.timeUpdated);
        const downloaded = latestAt !== null && latestAt === installedAt && this.notLoaded.has(mod.id);
        return {
          id: mod.id,
          title: latest?.title ?? mod.title ?? mod.name,
          installedAt,
          latestAt,
          available: downloaded || (latestAt !== null && latestAt !== installedAt),
          downloaded,
        };
      }),
    };
  }

  /** Whether a periodic check is due. */
  due(now: Date, checkMinutes: number): boolean {
    if (this.running) return false;
    if (!this.checkedAt) return now >= this.firstCheckAt;
    return now.getTime() - this.checkedAt.getTime() >= checkMinutes * 60_000;
  }

  /**
   * Re-reads the installed versions, the mod list and which downloaded mods the running game has
   * not loaded yet. From the files, so it holds across a restart of the manager as well.
   */
  refreshInstalled(): void {
    const { steam, mods, startedAt } = this.options;
    try {
      this.modList = mods();
    } catch {
      // An invalid content.yaml: keep the last good list.
    }
    this.installedBuild = steam.installedBuild();
    this.installedMods = steam.installedMods();
    // The mods are linked right before the launch, so nothing in them is newer than a start.
    const started = startedAt();
    const changed = started === null ? [] : this.modList.filter((mod) => steam.modChangedSince(mod.id, new Date(started)));
    this.notLoaded = new Set(changed.map((mod) => mod.id));
  }

  /** Asks Steam for the latest versions. Resolves false when skipped because the server is busy. */
  check(): Promise<boolean> {
    this.running ??= this.run().finally(() => (this.running = null));
    return this.running;
  }

  private async run(): Promise<boolean> {
    if (this.options.busy()) return false;
    const before = this.state();
    this.refreshInstalled();
    const [build, details] = await Promise.allSettled([
      this.options.steam.latestBuild(),
      this.options.workshop.details(this.modList.map((mod) => mod.id)),
    ]);
    const errors: string[] = [];
    if (build.status === 'fulfilled') this.latestBuild = build.value;
    else errors.push(`game: ${messageOf(build.reason)}`);
    if (details.status === 'fulfilled') this.latestMods = details.value;
    else errors.push(`mods: ${messageOf(details.reason)}`);

    const error = errors.length > 0 ? errors.join('; ') : null;
    if (error && error !== this.error) this.options.log(`Update check failed: ${error}`);
    this.error = error;
    this.checkedAt = this.now();
    this.logNews(before, this.state());
    return true;
  }

  /** Logs updates that were not available before this check. */
  private logNews(before: WatchedUpdates, after: WatchedUpdates): void {
    const { game } = after;
    if (game.available && (!before.game.available || before.game.latest !== game.latest)) {
      this.options.log(`Update check: game build ${game.installed ?? 'not installed'} → ${game.latest}`);
    }
    const news = after.mods.filter((mod) => {
      const earlier = before.mods.find((candidate) => candidate.id === mod.id);
      return mod.available && (!earlier?.available || earlier.latestAt !== mod.latestAt);
    });
    if (news.length > 0) this.options.log(`Update check: mod update for ${news.map((mod) => mod.title).join(', ')}`);
  }
}
