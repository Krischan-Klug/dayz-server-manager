import fs from 'node:fs';
import path from 'node:path';
import { CLOCK_SLACK_MS, READ_FLAGS } from '../logfiles.js';
import { messageOf } from '../shared/format.js';

const POLL_MS = 5000;
/** At most this much is read per poll; a burst is read over several polls. */
const CHUNK_BYTES = 1024 * 1024;

/** A player's death, without positions or IDs. */
export interface Kill {
  /** One line, e.g. "Ann was killed by Bob with M4-A1 from 120 m" */
  text: string;
  data: { victim: string; killer?: string; weapon?: string; distance?: number };
}

// The admin log names a player as `Player "Name" (DEAD) (id=… pos=<…>)`; `(DEAD)` only on the victim.
const PLAYER_LINE = /^\d{1,2}:\d{2}:\d{2} \| Player "(.+?)" (?:\(DEAD\) )?\([^()]*\)(.*)$/;
const BY_PLAYER = /^ killed by Player "(.+?)" (?:\(DEAD\) )?\([^()]*\)(?: with (.+?))?(?: from ([\d.]+) meters)?\s*$/;
const BY_OTHER = /^ killed by (.+?)\s*$/;
const DIED = /^ died\b/;
const SUICIDE = /^ committed suicide\b/;

/** Anything that looks like an ID or a position is cut out. */
const clean = (text: string) => text.replace(/\s*\((?:id|pos)=[^)]*\)/g, '').trim();

/**
 * A player's death from a line of the admin log, else null. Hits, unconsciousness and everything
 * else are ignored.
 */
export function parseKill(line: string): Kill | null {
  const player = PLAYER_LINE.exec(line.trimEnd());
  if (!player) return null;
  const victim = player[1]!;
  const rest = player[2]!;

  const byPlayer = BY_PLAYER.exec(rest);
  if (byPlayer) {
    const [, killer, weapon, meters] = byPlayer;
    const distance = meters === undefined ? undefined : Number(meters);
    const text = `${victim} was killed by ${killer}${weapon ? ` with ${weapon}` : ''}${distance === undefined ? '' : ` from ${Math.round(distance)} m`}`;
    return { text, data: { victim, killer: killer!, ...(weapon && { weapon }), ...(distance !== undefined && { distance }) } };
  }
  const byOther = BY_OTHER.exec(rest);
  const killer = byOther && clean(byOther[1]!);
  if (killer) return { text: `${victim} was killed by ${killer}`, data: { victim, killer } };
  if (DIED.test(rest)) return { text: `${victim} died`, data: { victim } };
  if (SUICIDE.test(rest)) return { text: `${victim} committed suicide`, data: { victim } };
  return null;
}

interface AdminLogOptions {
  /** The game's profiles folder, where it writes `*.ADM` */
  profilesDir: string;
  /** When the running server started, null while it is stopped */
  startedAt: () => string | null;
  /** Whether anyone wants the kills; nothing is read otherwise */
  wanted: () => boolean;
  onKill: (kill: Kill) => void;
  log: (text: string) => void;
  now?: () => Date;
}

/**
 * Follows the admin log of the running server for player deaths: the newest `.ADM` file written
 * since the start, read on from the last offset every few seconds. A run that was already going
 * when following began is read from its current end, so nothing is reported twice; a later run's
 * file from its beginning. The only game log the manager parses.
 */
export class AdminLog {
  private readonly now: () => Date;
  /** Since when kills are wanted; null while they are not */
  private since: number | null = null;
  private file: string | null = null;
  private offset = 0;
  private timer?: NodeJS.Timeout;
  private polling = false;
  /** The last read failure, logged once */
  private failure: string | null = null;

  constructor(private readonly options: AdminLogOptions) {
    this.now = options.now ?? (() => new Date());
  }

  start(): void {
    this.timer = setInterval(() => void this.poll(), POLL_MS);
  }

  stop(): void {
    clearInterval(this.timer);
  }

  async poll(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      await this.read();
      this.failure = null;
    } catch (error) {
      const reason = messageOf(error);
      if (reason !== this.failure) this.options.log(`Admin log not read: ${reason}`);
      this.failure = reason;
    } finally {
      this.polling = false;
    }
  }

  private async read(): Promise<void> {
    if (!this.options.wanted()) {
      this.since = null;
      this.file = null;
      return;
    }
    this.since ??= this.now().getTime();
    const startedAt = this.options.startedAt();
    const started = startedAt === null ? null : Date.parse(startedAt);
    const newest = started === null ? null : this.newest(started - CLOCK_SLACK_MS);
    if (started === null || !newest) {
      this.file = null;
      return;
    }
    if (newest.file !== this.file) {
      this.file = newest.file;
      this.offset = started >= this.since - CLOCK_SLACK_MS ? 0 : newest.size;
    }
    // Shorter than read so far: the file was replaced.
    if (newest.size < this.offset) this.offset = 0;
    if (newest.size === this.offset) return;

    const handle = await fs.promises.open(newest.file, READ_FLAGS);
    try {
      const buffer = Buffer.alloc(Math.min(newest.size - this.offset, CHUNK_BYTES));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, this.offset);
      const end = buffer.subarray(0, bytesRead).lastIndexOf(0x0a);
      // Only whole lines; a line longer than a chunk is skipped.
      if (end < 0) {
        if (bytesRead === CHUNK_BYTES) this.offset += bytesRead;
        return;
      }
      this.offset += end + 1;
      for (const line of buffer.subarray(0, end).toString('utf8').split('\n')) {
        const kill = parseKill(line);
        if (kill) this.options.onKill(kill);
      }
    } finally {
      await handle.close();
    }
  }

  /** The `.ADM` file written last since `since`, links never followed. */
  private newest(since: number): { file: string; size: number } | null {
    const { profilesDir } = this.options;
    if (!fs.existsSync(profilesDir)) return null;
    let newest: { file: string; size: number; modified: number } | null = null;
    for (const entry of fs.readdirSync(profilesDir, { withFileTypes: true })) {
      if (!entry.isFile() || !/\.adm$/i.test(entry.name)) continue;
      const file = path.join(profilesDir, entry.name);
      const { size, mtimeMs } = fs.statSync(file);
      if (mtimeMs < since) continue;
      if (!newest || mtimeMs > newest.modified || (mtimeMs === newest.modified && file > newest.file)) newest = { file, size, modified: mtimeMs };
    }
    return newest;
  }
}
