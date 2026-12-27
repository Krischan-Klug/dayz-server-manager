import { messageOf } from '../shared/format.js';
import { modTitle } from '../shared/mods.js';
import type { EventType } from '../shared/events.js';
import type { GameUpdate, ModRef, ModUpdate, UpdateState } from '../shared/types.js';
import type { SteamCmd } from '../steam/steamcmd.js';

/** The first check runs this long after the manager starts. */
const FIRST_CHECK_DELAY_MS = 30_000;

/** Update state without the hold reasons and the download, which `Maintenance` adds. */
type WatchedUpdates = Omit<UpdateState, 'game' | 'mods' | 'downloading'> & {
  game: Omit<GameUpdate, 'held'>;
  mods: Omit<ModUpdate, 'held'>[];
};

interface WatcherOptions {
  steam: Pick<SteamCmd, 'latestBuild' | 'installedBuild' | 'installedMods'>;
  /** Economy files a mod ships that are not loaded; only consulted for a newly available update */
  economy?: { unloaded(id: string): string[] };
  workshop: { details(ids: string[]): Promise<Map<string, { title: string; timeUpdated: number }>> };
  /** The mods of the content, in load order */
  mods: () => ModRef[];
  /**
   * Whether the server folder holds another version of the mod than the downloaded one (an
   * outdated mirror, see `mirrorOf`): the game runs the one before, the next start loads this one.
   */
  downloadedAhead: (mod: ModRef) => boolean;
  /** No check while the server is being updated or restarted */
  busy: () => boolean;
  /** Records an event; a new mod update that ships unloaded economy files goes here */
  record?: (type: EventType, text: string, data?: Record<string, string | number | string[]>) => void;
  log: (text: string) => void;
  now?: () => Date;
}

/** A mod's economy files that are shipped but not loaded, as the Overview banner counts them. */
export interface UnloadedEconomyFiles {
  id: string;
  title: string;
  /** Paths inside the mod's download, e.g. `release/types_custom_items.xml` */
  files: string[];
}

const iso = (seconds: number | undefined) => (seconds === undefined ? null : new Date(seconds * 1000).toISOString());

/** Compares installed game and mod versions with the latest ones on Steam. Errors end up in the state, never thrown. */
export class UpdateWatcher {
  private readonly now: () => Date;
  private readonly firstCheckAt: Date;
  private modList: ModRef[] = [];
  private installedBuild: string | null = null;
  private installedMods = new Map<string, number>();
  /** Mods downloaded since the last start loaded them: the game runs the version before, the next start loads this one */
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
        // An installation is not an update: nothing is available for a game that is not installed.
        available: this.installedBuild !== null && this.latestBuild !== null && this.latestBuild !== this.installedBuild,
      },
      mods: this.modList.map((mod) => {
        const latest = this.latestMods.get(mod.id);
        const installedAt = iso(this.installedMods.get(mod.id));
        const latestAt = iso(latest?.timeUpdated);
        const downloaded = latestAt !== null && latestAt === installedAt && this.notLoaded.has(mod.id);
        return {
          id: mod.id,
          title: latest?.title ?? modTitle(mod),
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
   * Re-reads the installed versions, the mod list and which downloaded mods no start has loaded
   * yet. From the files, so it holds across a restart of the manager as well.
   */
  refreshInstalled(): void {
    const { steam, mods, downloadedAhead } = this.options;
    try {
      this.modList = mods();
    } catch {
      // An invalid content.yaml: keep the last good list.
    }
    this.installedBuild = steam.installedBuild();
    this.installedMods = steam.installedMods();
    this.notLoaded = new Set(this.modList.filter(downloadedAhead).map((mod) => mod.id));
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
    this.reportNewEconomyFiles(before, this.state());
    return true;
  }

  /**
   * Reports a mod that first brought economy files that are not loaded yet, whether by an update
   * or by being installed for the first time. `before` is the state from the last check, so a
   * mod already available then stays silent until its download moves on again. A first install
   * has no `installedAt`, so it is told apart from an update there. The `economy` option is
   * optional, so a check without it records nothing.
   */
  private reportNewEconomyFiles(before: WatchedUpdates, after: WatchedUpdates): void {
    if (!this.options.record || !this.options.economy) return;
    for (const mod of after.mods) {
      if (!mod.available) continue;
      const earlier = before.mods.find((candidate) => candidate.id === mod.id);
      if (earlier?.available && earlier.latestAt === mod.latestAt) continue;
      let files: string[] = [];
      try {
        files = this.options.economy.unloaded(mod.id);
      } catch {
        continue;
      }
      if (files.length === 0) continue;
      const firstInstall = mod.installedAt === null;
      this.options.record(
        'economy-files',
        `${mod.title} ${firstInstall ? 'ships' : 'update ships'} ${files.length} new economy ${files.length === 1 ? 'file' : 'files'} not loaded yet`,
        { mods: [mod.id], files },
      );
    }
  }

  /** Logs updates that were not available before this check. */
  private logNews(before: WatchedUpdates, after: WatchedUpdates): void {
    const { game } = after;
    if (game.available && (!before.game.available || before.game.latest !== game.latest)) {
      this.options.log(`Update check: game build ${game.installed} → ${game.latest}`);
    }
    const news = after.mods.filter((mod) => {
      const earlier = before.mods.find((candidate) => candidate.id === mod.id);
      return mod.available && (!earlier?.available || earlier.latestAt !== mod.latestAt);
    });
    if (news.length > 0) this.options.log(`Update check: mod update for ${news.map((mod) => mod.title).join(', ')}`);
  }
}
