import fs from 'node:fs';
import path from 'node:path';
import type { ModRef } from '../config/schema.js';
import { walk } from '../config/files.js';

/** The game's own signing key, which comes with the server installation and always stays. */
const GAME_KEY = 'dayz.bikey';

/** Hard link when possible (same volume, no extra disk space), copy otherwise. */
function linkOrCopy(source: string, target: string): void {
  try {
    fs.linkSync(source, target);
  } catch {
    fs.copyFileSync(source, target);
  }
}

const isKey = (relative: string) => relative.toLowerCase().endsWith('.bikey');
/** Lowercase names of the signing keys among the relative paths. */
const keysIn = (paths: string[]) => paths.filter(isKey).map((relative) => path.basename(relative).toLowerCase());

/**
 * Mirrors each downloaded mod into the server folder as `@name`, with every path
 * lowercased (the Linux server cannot resolve mixed-case mod files), and installs
 * the mods' signing keys. Mod folders that are no longer configured are removed, and
 * with them their keys, unless a configured mod or the game brings the same key.
 * Returns the `@name` folder names in the given order.
 */
export function installMods(mods: ModRef[], sourceOf: (id: string) => string, serverDir: string): string[] {
  const keysDir = path.join(serverDir, 'keys');
  fs.mkdirSync(keysDir, { recursive: true });
  const keys = new Set([GAME_KEY]);

  const folders = mods.map((mod) => {
    const source = sourceOf(mod.id);
    if (!fs.existsSync(source)) throw new Error(`Mod ${mod.name} (${mod.id}) has not been downloaded`);

    const folder = `@${mod.name}`;
    const target = path.join(serverDir, folder);
    fs.rmSync(target, { recursive: true, force: true });

    const files = walk(source);
    for (const relative of files) {
      const to = path.join(target, relative.toLowerCase());
      fs.mkdirSync(path.dirname(to), { recursive: true });
      linkOrCopy(path.join(source, relative), to);
    }
    // Lowercase like the mod files: one file per key on a case-sensitive file system, whatever the mod's spelling.
    for (const relative of files.filter(isKey)) fs.copyFileSync(path.join(source, relative), path.join(keysDir, path.basename(relative).toLowerCase()));
    keysIn(files).forEach((key) => keys.add(key));
    return folder;
  });

  const stale = new Set<string>();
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
