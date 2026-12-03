import fs from 'node:fs';
import path from 'node:path';
import { writeAtomic } from '../atomic.js';
import { HttpError } from '../errors.js';
import { ACCESS_FILES } from '../server/layout.js';
import { oneLine } from '../shared/messages.js';
import { inner, PLAYER_ID, STEAM64 } from '../shared/players.js';
import type { WhitelistEntry, WhitelistInput } from '../shared/types.js';
import { playerId } from './ids.js';

// whitelist.txt: one player ID per line, a `//` comment may follow it. The manager writes the
// Steam64 ID at the start of the comment of an entry added by it, so the list can show it.
const ENTRY = new RegExp(`^(${inner(PLAYER_ID)})\\s*(?://(.*))?$`);
const STEAM64_NOTE = new RegExp(`^(${inner(STEAM64)})(?:\\s+(.*))?$`);

function parseEntry(line: string): WhitelistEntry | null {
  const match = ENTRY.exec(line.trim());
  if (!match) return null;
  const [, id, comment = ''] = match;
  const steam = STEAM64_NOTE.exec(comment.trim());
  // Only a Steam64 ID that belongs to the entry counts as one.
  if (steam && playerId(steam[1]!) === id) return { id: id!, note: steam[2]?.trim() ?? '', steam64: steam[1]! };
  return { id: id!, note: comment.trim(), steam64: null };
}

function formatEntry({ id, note, steam64 }: WhitelistEntry): string {
  const comment = [steam64, note].filter(Boolean).join(' ');
  return comment ? `${id}\t//${comment}` : id;
}

/**
 * The game's whitelist and login priority queue, read from and written to its own files in the
 * server folder. The game reads the whitelist while it runs.
 */
export class AccessLists {
  private readonly whitelistFile: string;
  private readonly priorityFile: string;

  constructor(serverDir: string) {
    this.whitelistFile = path.join(serverDir, ACCESS_FILES.whitelist);
    this.priorityFile = path.join(serverDir, ACCESS_FILES.priority);
  }

  whitelist(): WhitelistEntry[] {
    return this.lines(this.whitelistFile).flatMap((line) => parseEntry(line) ?? []);
  }

  /**
   * Replaces the entries; every other line, such as the stock header, stays. An ID may be a
   * Steam64 ID, which is converted and kept in the comment.
   */
  setWhitelist(inputs: WhitelistInput[]): WhitelistEntry[] {
    const entries = new Map<string, WhitelistEntry>();
    for (const { id: raw, note } of inputs) {
      const id = raw.trim();
      const steam64 = STEAM64.test(id) ? id : null;
      if (!steam64 && !PLAYER_ID.test(id)) throw new HttpError(400, `${id}: expected a Steam64 ID or a 44-character player ID`);
      const entry = { id: steam64 ? playerId(steam64) : id, note: oneLine(note), steam64 };
      if (!entries.has(entry.id)) entries.set(entry.id, entry);
    }
    const kept = this.lines(this.whitelistFile).filter((line) => !parseEntry(line));
    while (kept.length > 0 && !kept.at(-1)!.trim()) kept.pop();
    writeAtomic(this.whitelistFile, [...kept, ...[...entries.values()].map(formatEntry)].map((line) => `${line}\n`).join(''));
    return this.whitelist();
  }

  /** Steam64 IDs of priority.txt, separated by `;`. */
  priority(): string[] {
    const text = fs.existsSync(this.priorityFile) ? fs.readFileSync(this.priorityFile, 'utf8') : '';
    return [...new Set(text.split(/[;\s]+/).filter((id) => STEAM64.test(id)))];
  }

  setPriority(ids: string[]): string[] {
    const invalid = ids.find((id) => !STEAM64.test(id));
    if (invalid !== undefined) throw new HttpError(400, `${invalid}: expected a Steam64 ID`);
    writeAtomic(this.priorityFile, [...new Set(ids)].join(';'));
    return this.priority();
  }

  private lines(file: string): string[] {
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/) : [];
  }
}
