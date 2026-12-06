import fs from 'node:fs';
import path from 'node:path';
import { walk } from '../paths.js';
import type { ModRef } from '../shared/types.js';

/** The game's own signing key, which comes with the server installation and always stays. */
const GAME_KEY = 'dayz.bikey';

/**
 * File systems keep modification times to 2 s at the coarsest (FAT), so a copy's time is at most
 * that far from its source's.
 */
const COPY_TIME_WINDOW_NS = 2_000_000_000n;

/** Where a mod is mirrored: its `@name` folder in the server folder. */
const folderOf = (mod: ModRef) => `@${mod.name}`;

/**
 * Hard link when possible (same volume, no extra disk space), copy otherwise. A copy takes the
 * modification time along: with the size, that tells `isTwin` whose copy it is.
 */
function linkOrCopy(source: string, target: string): void {
  try {
    fs.linkSync(source, target);
  } catch {
    fs.copyFileSync(source, target);
    const { atime, mtime } = fs.statSync(source);
    fs.utimesSync(target, atime, mtime);
  }
}

/**
 * Whether `twin` is the Workshop file `source` as `linkOrCopy` put it into the server folder: the
 * same file under a second name, or, where linking is impossible, a copy of it, which has its size
 * and modification time. A file SteamCMD has put in the place of `source` since is neither: it is
 * another file, written at another time.
 */
function isTwin(source: fs.BigIntStats | undefined, twin: fs.BigIntStats | undefined): boolean {
  if (!source || !twin) return false;
  if (twin.dev === source.dev && twin.ino === source.ino) return true;
  const apart = twin.mtimeNs - source.mtimeNs;
  return twin.size === source.size && apart < COPY_TIME_WINDOW_NS && -apart < COPY_TIME_WINDOW_NS;
}

/**
 * The files of a downloaded item by their place in its mirror, which is their path in lowercase:
 * the Linux server cannot resolve mixed-case mod files. Of two paths that differ only in case,
 * which no Windows client could hold either, the first stays. The one answer to what a mirror
 * holds, for making it and for judging it.
 */
function mirrorFiles(source: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const relative of walk(source)) {
    const place = relative.toLowerCase();
    if (!files.has(place)) files.set(place, relative);
  }
  return files;
}

/** How a mod's `@name` folder stands to its download, see `mirrorOf`. */
export type Mirror = 'current' | 'outdated' | 'missing';

/**
 * How the mod's `@name` folder in the server folder stands to the downloaded Workshop item in
 * `source`: `missing` when no start has mirrored the mod yet, `current` when it is that item as
 * `installMods` mirrors it (every file of the item has its twin there, and the folder holds
 * nothing else), `outdated` when it mirrors something else. SteamCMD replaces a changed file with
 * a new one instead of rewriting it, so a version downloaded after the mirroring lacks its twins:
 * the folder is outdated until the next start mirrors the mod again, and the game runs the
 * version before. Told from the files alone, so it holds across a restart of the manager and
 * needs no clock.
 */
export function mirrorOf(mod: ModRef, source: string, serverDir: string): Mirror {
  const target = path.join(serverDir, folderOf(mod));
  if (!fs.existsSync(target)) return 'missing';
  if (!fs.existsSync(source)) return 'outdated';
  const stat = (file: string) => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  const files = mirrorFiles(source);
  const mirrored =
    files.size === walk(target).length &&
    [...files].every(([place, relative]) => isTwin(stat(path.join(source, relative)), stat(path.join(target, place))));
  return mirrored ? 'current' : 'outdated';
}

const isKey = (relative: string) => relative.toLowerCase().endsWith('.bikey');
/** Lowercase names of the signing keys among the relative paths. */
const keysIn = (paths: string[]) => paths.filter(isKey).map((relative) => path.basename(relative).toLowerCase());

/**
 * Mirrors each downloaded mod into the server folder as `@name` (see `mirrorFiles`) and installs
 * the mods' signing keys. A mod whose mirror is `current` stays as it is; any other is mirrored
 * anew. Keys that a mod's version before brought, and the keys of mod folders that are no longer
 * configured, which are removed, go as well, unless a configured mod or the game brings the same
 * key. `mirrors` are the mods' states as `mirrorOf` tells them, in the order of `mods`. Refuses
 * before it changes anything when a mod has not been downloaded, so a start that fails on this
 * has mirrored nothing. Returns the `@name` folder names in the given order.
 */
export function installMods(
  mods: ModRef[],
  sourceOf: (id: string) => string,
  serverDir: string,
  mirrors: Mirror[] = mods.map((mod) => mirrorOf(mod, sourceOf(mod.id), serverDir)),
): string[] {
  const absent = mods.find((mod) => !fs.existsSync(sourceOf(mod.id)));
  if (absent) throw new Error(`Mod ${absent.name} (${absent.id}) has not been downloaded`);

  const keysDir = path.join(serverDir, 'keys');
  fs.mkdirSync(keysDir, { recursive: true });
  const keys = new Set([GAME_KEY]);
  const stale = new Set<string>();

  const folders = mods.map((mod, index) => {
    const source = sourceOf(mod.id);
    const folder = folderOf(mod);
    const target = path.join(serverDir, folder);
    const files = mirrorFiles(source);
    if (mirrors[index] !== 'current') {
      keysIn(walk(target)).forEach((key) => stale.add(key));
      fs.rmSync(target, { recursive: true, force: true });
      // Also for an item without files: the folder is what the game is told to load.
      fs.mkdirSync(target, { recursive: true });
      for (const [place, relative] of files) {
        const to = path.join(target, place);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        linkOrCopy(path.join(source, relative), to);
      }
    }
    // Lowercase like the mod files: one file per key on a case-sensitive file system, whatever the mod's spelling.
    for (const [place, relative] of files) if (isKey(place)) fs.copyFileSync(path.join(source, relative), path.join(keysDir, path.basename(place)));
    keysIn([...files.keys()]).forEach((key) => keys.add(key));
    return folder;
  });

  for (const entry of fs.readdirSync(serverDir)) {
    if (!entry.startsWith('@') || folders.includes(entry)) continue;
    const dir = path.join(serverDir, entry);
    keysIn(walk(dir)).forEach((key) => stale.add(key));
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const entries = fs.readdirSync(keysDir);
  for (const entry of entries) {
    const key = entry.toLowerCase();
    // A stale key goes in every spelling; a kept one also loses other spellings next to its lowercase copy.
    const otherSpelling = entry !== key && entries.includes(key);
    if ((stale.has(key) && !keys.has(key)) || (keys.has(key) && otherSpelling)) fs.rmSync(path.join(keysDir, entry), { force: true });
  }
  return folders;
}
