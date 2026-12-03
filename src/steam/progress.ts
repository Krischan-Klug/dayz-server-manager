import type { Progress } from '../shared/types.js';

type Bytes = NonNullable<Progress['bytes']>;

/** What one line of SteamCMD's output says about where it is. */
export type SteamStep =
  /** SteamCMD replaces itself with a newer version, before it does anything else */
  | { kind: 'self-update'; percent?: number; bytes?: Bytes }
  | { kind: 'login' }
  /** A state of `app_update`, named as SteamCMD names it: `downloading`, `verifying update`, `reconfiguring` … */
  | { kind: 'game'; phase: string; percent?: number; bytes?: Bytes }
  | { kind: 'mod'; id: string }
  | { kind: 'mod-done'; id: string };

/** A step, or what `SteamCmd` does around its process and no line tells. */
export type SteamEvent = SteamStep | { kind: 'install' } | { kind: 'attempt'; attempt: number; attempts: number };

const SELF_DOWNLOAD = /^\[\s*(\d+)%\] Downloading update \((\d+) of (\d+) KB\)/;
const SELF_INSTALL = /^\[[\s\d%-]+\] (?:Download complete|Applying update|Extracting package|Installing update|Cleaning up)/i;
const APP_STATE = /^\s*Update state \(0x[0-9a-f]+\) ([^,]+), progress: ([\d.]+) \((\d+) \/ (\d+)\)/;
const ITEM_START = /^Downloading item (\d+)/;
/** Not anchored: SteamCMD echoes the next command at the end of this line, and may do so in front of it. */
const ITEM_DONE = /Success\. Downloaded item (\d+)/;

/**
 * The step a line of SteamCMD's output stands for, null for a line that tells nothing about it.
 * Lines arrive whole: "Logging in user … OK" only ends once the login is over, so the line before
 * it, "Loading Steam API", is what marks its beginning.
 */
export function parseSteamLine(line: string): SteamStep | null {
  const item = ITEM_DONE.exec(line);
  if (item) return { kind: 'mod-done', id: item[1]! };
  const start = ITEM_START.exec(line);
  if (start) return { kind: 'mod', id: start[1]! };

  const state = APP_STATE.exec(line);
  if (state) {
    const [, phase, percent, done, total] = state;
    // The state between two others, and the last one of a run: it names nothing.
    if (phase === 'unknown') return null;
    // Without a total there is nothing to measure against, whatever the percentage says.
    if (Number(total) === 0) return { kind: 'game', phase: phase! };
    return { kind: 'game', phase: phase!, percent: Number(percent), bytes: { done: Number(done), total: Number(total) } };
  }

  const download = SELF_DOWNLOAD.exec(line);
  if (download) {
    const [, percent, done, total] = download;
    return { kind: 'self-update', percent: Number(percent), bytes: { done: Number(done) * 1024, total: Number(total) * 1024 } };
  }
  if (SELF_INSTALL.test(line)) return { kind: 'self-update' };
  if (line.startsWith('Loading Steam API')) return { kind: 'login' };
  return null;
}

function gameStep(phase: string): string {
  if (phase === 'downloading') return 'Downloading the game';
  if (phase.startsWith('verifying')) return 'Verifying the game';
  return `Game update: ${phase}`;
}

/** A mod of a run, with the name its step shows. */
export interface StepMod {
  id: string;
  title: string;
}

/**
 * Turns the events of one `SteamCmd` call into what the UI shows. It follows the call: which of
 * `mods` are done, so a mod's place in the series stays right when a later attempt starts over
 * with the rest. Null for an event that changes nothing on screen.
 */
export function steamProgress(mods: StepMod[] = []): (event: SteamEvent) => Progress | null {
  const done = new Set<string>();
  let again = '';

  return (event) => {
    switch (event.kind) {
      case 'install':
        return { step: 'Downloading SteamCMD' };
      case 'self-update':
        return { step: 'Updating SteamCMD', percent: event.percent, bytes: event.bytes };
      case 'login':
        return { step: 'Signing in to Steam' };
      case 'game':
        return { step: gameStep(event.phase), percent: event.percent, bytes: event.bytes };
      case 'attempt':
        again = ` (attempt ${event.attempt} of ${event.attempts})`;
        return { step: `Downloading the remaining mods${again}` };
      case 'mod': {
        const title = mods.find((mod) => mod.id === event.id)?.title ?? event.id;
        const series = { index: Math.min(done.size + 1, mods.length), count: mods.length };
        return { step: `Mod ${series.index} of ${series.count}: ${title}${again}`, series };
      }
      case 'mod-done':
        done.add(event.id);
        return null;
    }
  };
}
