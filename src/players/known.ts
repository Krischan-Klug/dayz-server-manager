import fs from 'node:fs';
import { z } from 'zod';
import { writeAtomic } from '../atomic.js';
import { messageOf } from '../shared/format.js';
import type { KnownPlayer, KnownSort } from '../shared/types.js';
import type { PlayerRef } from './tracker.js';

/** The oldest players are dropped beyond this many. */
const CAPACITY = 5000;
/** Earlier names kept per player */
const MAX_NAMES = 10;
const WRITE_DELAY_MS = 10_000;

const knownPlayer = z.object({
  guid: z.string(),
  name: z.string(),
  names: z.array(z.string()).default([]),
  lastSeen: z.string(),
  sessions: z.number().int().nonnegative().default(0),
  playtimeMs: z.number().nonnegative().default(0),
}) satisfies z.ZodType<KnownPlayer>;

/** `players.json` */
const fileSchema = z.object({
  version: z.literal(1).default(1),
  players: z.array(knownPlayer).default([]),
  /** Sessions going when the file was written: GUID to join time */
  open: z.record(z.string(), z.string()).default({}),
  /** When the file was written: the latest time a session going then is known to have lasted */
  savedAt: z.string().optional(),
});

interface KnownPlayersOptions {
  capacity?: number;
  writeDelayMs?: number;
  now?: () => Date;
}

/**
 * Every player who has been on the server, by BattlEye GUID, in `players.json`, with the number
 * of sessions and the time connected, from join to leave. Sessions still going are written too, so
 * a manager that restarts while the game runs carries them on (`adopt`). Written a while after a
 * change, so a burst of joins is one write. Holds no IP addresses. It is only a cache of
 * who was seen: a file that cannot be read is moved aside and a new list begins.
 */
export class KnownPlayers {
  private readonly players = new Map<string, KnownPlayer>();
  /** Sessions going: GUID to join time */
  private readonly open = new Map<string, string>();
  /**
   * Until `adopt`: when the file was written, the latest time its sessions are known to have gone
   * on. The game may have been down since, so nothing after it counts as time connected.
   */
  private lastKnown: string | undefined;
  private readonly capacity: number;
  private readonly writeDelayMs: number;
  private readonly now: () => Date;
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly file: string,
    private readonly log: (text: string) => void,
    options: KnownPlayersOptions = {},
  ) {
    this.capacity = options.capacity ?? CAPACITY;
    this.writeDelayMs = options.writeDelayMs ?? WRITE_DELAY_MS;
    this.now = options.now ?? (() => new Date());
    if (!fs.existsSync(file)) return;
    try {
      const { players, open, savedAt } = fileSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
      players.sort((a, b) => a.lastSeen.localeCompare(b.lastSeen));
      for (const player of players) this.players.set(player.guid, player);
      for (const [guid, since] of Object.entries(open)) this.open.set(guid, since);
      this.lastKnown = savedAt;
    } catch (error) {
      const aside = `${file}.unreadable`;
      fs.renameSync(file, aside);
      log(`Known players could not be read, starting a new list; the old file is now ${aside}: ${messageOf(error)}`);
    }
  }

  /** Notes a player who joined: one more session, going until `left`. */
  joined(player: PlayerRef): void {
    this.touch(player, player.since);
    this.open.set(player.guid, player.since);
    this.update(player.guid, (known) => ({ ...known, sessions: known.sessions + 1 }));
  }

  /** Notes a player who left: the session ends now. */
  left(player: PlayerRef): void {
    const at = this.now().toISOString();
    this.touch(player, at);
    this.close(player.guid, at, player.since);
  }

  /**
   * Takes over the players found online when the manager starts. A session the file knows to be going
   * carries on; anyone else begins one now. A session of someone no longer online ended when the
   * file was last written, the latest time known.
   */
  adopt(players: PlayerRef[]): void {
    const online = new Set(players.map(({ guid }) => guid));
    const at = this.now().toISOString();
    for (const [guid, since] of [...this.open]) {
      if (online.has(guid)) continue;
      this.close(guid, this.lastKnown ?? at, since);
    }
    this.lastKnown = undefined;
    for (const player of players) {
      if (this.open.has(player.guid)) this.touch(player, at);
      else this.joined(player);
    }
  }

  get(guid: string): KnownPlayer | undefined {
    const known = this.players.get(guid);
    return known && this.withOpenSession(known);
  }

  /**
   * The players a name of whom, or whose GUID, contains the text, the greatest first by the sort;
   * of equal ones the last seen first.
   */
  search(text: string, limit: number, sort: KnownSort = 'lastSeen'): KnownPlayer[] {
    const query = text.trim().toLowerCase();
    // Map order is the order of the last sighting, so reversed it is the last seen first.
    const matching = [...this.players.values()]
      .reverse()
      .filter((player) => !query || player.guid.includes(query) || player.names.some((name) => name.toLowerCase().includes(query)));
    if (sort === 'lastSeen') return matching.slice(0, limit).map((player) => this.withOpenSession(player));
    const found = matching.map((player) => this.withOpenSession(player));
    const key = sort === 'sessions' ? 'sessions' : 'playtimeMs';
    // Sorting is stable, so equal ones stay last seen first.
    return found.sort((a, b) => b[key] - a[key]).slice(0, limit);
  }

  /**
   * Writes pending changes now; with `force`, also when nothing changed, so that the time the
   * sessions going are known to have lasted is current. The manager does that when it stops.
   */
  flush(force = false): void {
    if (!this.timer && !force) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    try {
      const savedAt = this.lastKnown ?? this.now().toISOString();
      writeAtomic(this.file, JSON.stringify({ version: 1, players: [...this.players.values()], open: Object.fromEntries(this.open), savedAt }));
    } catch (error) {
      this.log(`Known players could not be saved: ${messageOf(error)}`);
    }
  }

  /** A player's names and last sighting at the time given. */
  private touch({ guid, name }: PlayerRef, at: string): void {
    const earlier = this.players.get(guid);
    const names = [...(earlier?.names ?? []).filter((other) => other !== name), name].slice(-MAX_NAMES);
    this.store({ sessions: 0, playtimeMs: 0, ...earlier, guid, name, names, lastSeen: at });
  }

  private update(guid: string, change: (known: KnownPlayer) => KnownPlayer): void {
    const known = this.players.get(guid);
    if (known) this.players.set(guid, change(known));
  }

  /** Ends the session of a player, which began at `since`. */
  private close(guid: string, end: string, since: string): void {
    const began = this.open.get(guid) ?? since;
    this.open.delete(guid);
    const elapsed = Math.max(0, Date.parse(end) - Date.parse(began));
    this.update(guid, (known) => ({ ...known, playtimeMs: known.playtimeMs + elapsed }));
    this.timer ??= setTimeout(() => this.flush(), this.writeDelayMs);
  }

  /** The player as last seen, so the oldest come first; the oldest are dropped beyond the capacity. */
  private store(player: KnownPlayer): void {
    this.players.delete(player.guid);
    this.players.set(player.guid, player);
    for (const oldest of this.players.keys()) {
      if (this.players.size <= this.capacity) break;
      this.players.delete(oldest);
      this.open.delete(oldest);
    }
    this.timer ??= setTimeout(() => this.flush(), this.writeDelayMs);
  }

  private withOpenSession(known: KnownPlayer): KnownPlayer {
    const since = this.open.get(known.guid);
    if (since === undefined) return known;
    const until = this.lastKnown ? Date.parse(this.lastKnown) : this.now().getTime();
    return { ...known, playtimeMs: known.playtimeMs + Math.max(0, until - Date.parse(since)) };
  }
}
