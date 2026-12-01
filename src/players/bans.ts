import fs from 'node:fs';
import path from 'node:path';
import { writeAtomic } from '../atomic.js';
import { HttpError } from '../errors.js';
import { parsePlayers } from '../server/rcon.js';
import { oneLine } from '../shared/messages.js';
import { BE_GUID, STEAM64 } from '../shared/players.js';
import type { Ban, Status } from '../shared/types.js';
import { battlEyeGuid } from './ids.js';

/** A ban as BattlEye keeps it; the player's name is added by whoever knows it. */
export type BanEntry = Omit<Ban, 'name'>;

/** What the ban list needs of the server. */
export interface BanServer {
  readonly busy: boolean;
  status(): Pick<Status, 'state' | 'rconConnected'>;
  command(command: string): Promise<string>;
}

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const kindOf = (id: string): BanEntry['kind'] | null => (BE_GUID.test(id) ? 'guid' : IPV4.test(id) ? 'ip' : null);

/** A BattlEye GUID from a GUID or a Steam64 ID; 400 for anything else. */
export function guidOf(player: string): string {
  const id = player.trim().toLowerCase();
  if (BE_GUID.test(id)) return id;
  if (STEAM64.test(id)) return battlEyeGuid(id);
  throw new HttpError(400, 'Expected a BattlEye GUID (32 hex digits) or a Steam64 ID (17 digits)');
}

// `bans` output: "0  0123…cdef perm Cheating" under "GUID Bans:", "1  10.0.0.5 120 Spam" under "IP Bans:".
const BAN_ROW = /^(\d+)\s+(\S+)\s+(perm|-?\d+)(?:\s+(.*))?$/i;

/** Parses the answer to BattlEye's `bans` command. */
export function parseBans(output: string): BanEntry[] {
  return output.split('\n').flatMap((raw) => {
    const match = BAN_ROW.exec(raw.trim());
    if (!match) return [];
    const [, index, id, left, reason] = match;
    const kind = kindOf(id!);
    if (!kind) return [];
    const minutes = Number(left);
    return [{ index: Number(index), kind, id: id!, minutesLeft: Number.isNaN(minutes) || minutes < 0 ? null : minutes, reason: reason?.trim() ?? '' }];
  });
}

// battleye/bans.txt: "<GUID or IP> <unix time the ban ends, -1 for never> <reason>"
const FILE_LINE = /^(\S+)\s+(-?\d+)(?:\s+(.*))?$/;

/**
 * BattlEye's ban list, the only one the manager keeps. While RCon is connected it goes through
 * BattlEye, which saves `battleye/bans.txt` on `writeBans`; while the server is stopped the file
 * is read and written directly. New bans are GUID bans; IP bans are listed and can be removed.
 */
export class Bans {
  private readonly file: string;

  constructor(
    serverDir: string,
    private readonly server: BanServer,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.file = path.join(serverDir, 'battleye', 'bans.txt');
  }

  async list(): Promise<BanEntry[]> {
    if (this.source() === 'rcon') return parseBans(await this.server.command('bans'));
    return this.readFile().flatMap(({ entry }) => (entry && entry.minutesLeft !== 0 ? [entry] : []));
  }

  /**
   * Bans a GUID for `minutes`, 0 for ever. A player online with that GUID is banned in his slot,
   * which kicks him at once. Returns whether he was online.
   */
  async add(guid: string, minutes: number, reason: string): Promise<boolean> {
    const text = oneLine(reason);
    if (this.source(true) === 'file') {
      const end = minutes === 0 ? -1 : Math.floor(this.now().getTime() / 1000) + minutes * 60;
      this.writeFile([...this.readFile().map(({ line }) => line), `${guid} ${end} ${text}`.trim()]);
      return false;
    }
    const online = parsePlayers(await this.server.command('players')).find((player) => player.guid === guid);
    await this.server.command(`${online ? `ban ${online.slot}` : `addBan ${guid}`} ${minutes} ${text}`.trim());
    await this.server.command('writeBans');
    return online !== undefined;
  }

  /** Removes entry `index`, only while that entry still bans `id`: numbers shift as bans end or go. */
  async remove(index: number, id: string): Promise<BanEntry> {
    const source = this.source(true);
    const entries = source === 'rcon' ? parseBans(await this.server.command('bans')) : this.readFile().flatMap(({ entry }) => (entry ? [entry] : []));
    const entry = entries.find((candidate) => candidate.index === index);
    if (entry?.id !== id) throw new HttpError(409, 'The ban list has changed, reload it');
    if (source === 'file') {
      this.writeFile(this.readFile().flatMap(({ line, entry: other }) => (other?.index === index ? [] : [line])));
    } else {
      await this.server.command(`removeBan ${index}`);
      await this.server.command('writeBans');
    }
    return entry;
  }

  /** RCon while connected, the file while the server is stopped; a write also waits for other operations. */
  private source(write = false): 'rcon' | 'file' {
    const { state, rconConnected } = this.server.status();
    if (rconConnected) return 'rcon';
    if (state !== 'stopped') throw new HttpError(409, 'RCon is not connected yet, try again in a moment');
    if (write && this.server.busy) throw new HttpError(409, 'Another operation is in progress');
    return 'file';
  }

  /** Every line of the file, with the entry it holds; `minutesLeft` is 0 once a ban has ended. */
  private readFile(): { line: string; entry: BanEntry | null }[] {
    if (!fs.existsSync(this.file)) return [];
    const seconds = this.now().getTime() / 1000;
    let index = 0;
    return fs
      .readFileSync(this.file, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .map((line) => {
        const match = FILE_LINE.exec(line.trim());
        const kind = match && kindOf(match[1]!);
        if (!match || !kind) return { line, entry: null };
        const end = Number(match[2]);
        const minutesLeft = end === -1 ? null : Math.max(0, Math.ceil((end - seconds) / 60));
        return { line, entry: { index: index++, kind, id: match[1]!, minutesLeft, reason: match[3]?.trim() ?? '' } };
      });
  }

  private writeFile(lines: string[]): void {
    writeAtomic(this.file, lines.map((line) => `${line}\n`).join(''));
  }
}
