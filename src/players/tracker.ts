import type { RconPlayer } from '../server/rcon.js';
import type { Player } from '../shared/types.js';

/** A player as the join and leave events name them. */
export interface PlayerRef {
  slot: number;
  name: string;
  guid: string;
}

export type TrackerEvent = 'joined' | 'left';
type Listener = (player: PlayerRef) => void;

// Server messages BattlEye sends over RCon. Connects are not read: they carry the IP address.
const VERIFIED = /^Verified GUID \(([0-9a-f]{32})\) of player #(\d+) (.+)$/;
const DISCONNECTED = /^Player #(\d+) (.+) disconnected$/;
const KICKED = /^Player #(\d+) (.+) \([0-9a-f]{32}\) has been kicked by BattlEye/;

/**
 * Who is online: kept current by BattlEye's server messages between `players` polls, which
 * correct whatever a lost message got wrong. Emits `joined` once a player's GUID is verified and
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

  /** Reads a server message; anything but a verified join or a leave is ignored. */
  message(text: string): void {
    const verified = VERIFIED.exec(text);
    if (verified) {
      const [, guid, slot, name] = verified;
      return this.join({ slot: Number(slot), name: name!, guid: guid!, ping: 0, lobby: true });
    }
    const gone = DISCONNECTED.exec(text) ?? KICKED.exec(text);
    if (gone) this.leave(Number(gone[1]));
  }

  /** Takes the `players` list as the truth: verified players not known yet join, others leave. */
  sync(players: RconPlayer[]): void {
    const adopt = !this.adopted;
    this.adopted = true;
    for (const { slot, guid } of this.online.values()) {
      if (!players.some((player) => player.slot === slot && player.guid === guid)) this.leave(slot);
    }
    for (const { verified, ...player } of players) {
      const known = this.online.get(player.slot);
      if (known) this.online.set(player.slot, { ...known, ping: player.ping, lobby: player.lobby, name: player.name });
      else if (verified) this.join(player, adopt);
    }
  }

  /** The server has stopped: everyone has left. */
  clear(): void {
    for (const slot of [...this.online.keys()]) this.leave(slot);
  }

  private join(player: Omit<Player, 'since'>, silent = false): void {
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
