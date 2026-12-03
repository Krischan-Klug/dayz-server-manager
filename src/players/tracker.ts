import type { RconPlayer } from '../server/rcon.js';
import { BE_GUID, inner } from '../shared/players.js';
import type { Player } from '../shared/types.js';

/** A player as the join and leave events name them. */
export interface PlayerRef {
  slot: number;
  name: string;
  guid: string;
}

type TrackerEvent = 'joined' | 'left';
type Listener = (player: PlayerRef) => void;

// Server messages BattlEye sends over RCon. Connects are not read: they carry the IP address.
// A player joins once either message names the GUID: real servers were seen never to send the
// verification.
const GUID = inner(BE_GUID);
const JOINS = [
  new RegExp(`^Player #(?<slot>\\d+) (?<name>.+) - BE GUID: (?<guid>${GUID})$`),
  new RegExp(`^Verified GUID \\((?<guid>${GUID})\\) of player #(?<slot>\\d+) (?<name>.+)$`),
];
const DISCONNECTED = /^Player #(\d+) (.+) disconnected$/;
const KICKED = new RegExp(`^Player #(\\d+) (.+) \\(${GUID}\\) has been kicked by BattlEye`);

/**
 * Who is online: kept current by BattlEye's server messages between `players` polls, which
 * correct whatever a lost message got wrong. Emits `joined` once BattlEye names a player's GUID and
 * `left` when the player is gone. Players already online when the manager starts are taken over
 * without an event.
 */
export class PlayerTracker {
  private readonly online = new Map<number, Player>();
  private readonly listeners: Record<TrackerEvent, Set<Listener>> = { joined: new Set(), left: new Set() };
  /** The first poll has been taken over */
  private adopted = false;

  constructor(private readonly now: () => Date = () => new Date()) {}

  on(event: TrackerEvent, listener: Listener): () => void {
    this.listeners[event].add(listener);
    return () => this.listeners[event].delete(listener);
  }

  list(): Player[] {
    return [...this.online.values()].sort((a, b) => a.slot - b.slot);
  }

  /** Reads a server message; anything but a join with GUID or a leave is ignored. */
  message(text: string): void {
    const joined = JOINS.map((pattern) => pattern.exec(text)?.groups).find(Boolean);
    if (joined) return this.join({ slot: Number(joined.slot), name: joined.name!, guid: joined.guid!, ping: 0, lobby: true });
    const gone = DISCONNECTED.exec(text) ?? KICKED.exec(text);
    if (gone) this.leave(Number(gone[1]));
  }

  /** Takes the `players` list as the truth: players not known yet join, others leave. */
  sync(players: RconPlayer[]): void {
    const adopt = !this.adopted;
    this.adopted = true;
    for (const { slot, guid } of this.online.values()) {
      if (!players.some((player) => player.slot === slot && player.guid === guid)) this.leave(slot);
    }
    for (const player of players) {
      const known = this.online.get(player.slot);
      if (known) this.online.set(player.slot, { ...known, ping: player.ping, lobby: player.lobby, name: player.name });
      else this.join(player, adopt);
    }
  }

  /** The server has stopped: everyone has left. */
  clear(): void {
    for (const slot of [...this.online.keys()]) this.leave(slot);
  }

  private join(player: RconPlayer, silent = false): void {
    const earlier = this.online.get(player.slot);
    if (earlier?.guid === player.guid) return;
    if (earlier) this.leave(player.slot);
    this.online.set(player.slot, { ...player, since: this.now().toISOString() });
    if (!silent) this.emit('joined', player);
  }

  private leave(slot: number): void {
    const player = this.online.get(slot);
    if (!player) return;
    this.online.delete(slot);
    this.emit('left', player);
  }

  private emit(event: TrackerEvent, { slot, name, guid }: PlayerRef): void {
    for (const listener of this.listeners[event]) listener({ slot, name, guid });
  }
}
