// Values as text, the same in the manager's logs, history and reports and in the UI.

/** "1 mod", "3 mods" */
export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** "Mods added" from "mods added": a text as the start of a sentence or a line of its own. */
export const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Names listed by `names` before the rest is counted */
const MAX_NAMES = 5;

/** "a, b and 3 more": the first names of a list, the rest counted. */
export function names(list: string[]): string {
  const shown = list.slice(0, MAX_NAMES).join(', ');
  return list.length > MAX_NAMES ? `${shown} and ${list.length - MAX_NAMES} more` : shown;
}

/** The message of anything thrown, which need not be an `Error`. */
export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * "HH:MM" in `timeZone`, by default the local one: restart times in messages to players, and in
 * their preview, which passes the server's zone.
 */
export const clock = (date: Date, timeZone?: string) => date.toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' });

/** "512 B", "1.5 KB", "3.2 MB", "5.8 GB" */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

/** "2 h 5 min", "5 min", "40 s": a span of time, to the minute from a minute on. */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const [hours, minutes] = [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60)];
  if (hours > 0) return `${hours} h ${minutes} min`;
  return minutes > 0 ? `${minutes} min` : `${seconds} s`;
}

/** "2026-12-02_15-03-18", local time: names of files the manager writes, which then sort by time. */
export const fileStamp = (date: Date) => date.toLocaleString('sv-SE').replace(' ', '_').replaceAll(':', '-');
