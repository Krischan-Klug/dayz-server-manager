import fs from 'node:fs';
import { writeAtomic } from '../atomic.js';
import { messageOf } from '../errors.js';
import type { KnownPlayer } from '../shared/types.js';
import type { PlayerRef } from './tracker.js';

/** The oldest players are dropped beyond this many. */
const CAPACITY = 5000;
/** Earlier names kept per player */
const MAX_NAMES = 10;
const WRITE_DELAY_MS = 10_000;

export interface KnownPlayersOptions {
  capacity?: number;
  writeDelayMs?: number;
  now?: () => Date;
}

/**
 * Every player who has been on the server, by BattlEye GUID, in `players.json`. Written a while
 * after a change, so a burst of joins is one write. Holds no IP addresses.
 */
export class KnownPlayers {
  private readonly players = new Map<string, KnownPlayer>();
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
    try {
      const saved = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as KnownPlayer[]) : [];
      saved.sort((a, b) => a.lastSeen.localeCompare(b.lastSeen));
      for (const player of saved) this.players.set(player.guid, player);
    } catch (error) {
      log(`Known players could not be read, starting a new list: ${messageOf(error)}`);
    }
  }

  /** Notes a player who joined or left. */
  seen({ guid, name }: PlayerRef): void {
    const at = this.now().toISOString();
    const earlier = this.players.get(guid);
    const names = [...(earlier?.names ?? []).filter((other) => other !== name), name].slice(-MAX_NAMES);
    // Map order is the order of the last sighting, so the oldest come first.
    this.players.delete(guid);
    this.players.set(guid, { guid, name, names, firstSeen: earlier?.firstSeen ?? at, lastSeen: at });
    for (const oldest of this.players.keys()) {
      if (this.players.size <= this.capacity) break;
      this.players.delete(oldest);
    }
    this.timer ??= setTimeout(() => this.flush(), this.writeDelayMs);
  }

  get(guid: string): KnownPlayer | undefined {
    return this.players.get(guid);
  }

  /** The players a name of whom, or whose GUID, contains the text; the last seen first. */
  search(text: string, limit: number): KnownPlayer[] {
    const query = text.trim().toLowerCase();
    const found: KnownPlayer[] = [];
    for (const player of [...this.players.values()].reverse()) {
      if (found.length >= limit) break;
      if (!query || player.guid.includes(query) || player.names.some((name) => name.toLowerCase().includes(query))) found.push(player);
    }
    return found;
  }

  /** Writes pending changes now. */
  flush(): void {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    try {
      writeAtomic(this.file, JSON.stringify([...this.players.values()]));
    } catch (error) {
      this.log(`Known players could not be saved: ${messageOf(error)}`);
    }
  }
}
