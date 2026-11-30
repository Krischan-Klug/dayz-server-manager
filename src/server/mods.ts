import fs from 'node:fs';
import path from 'node:path';
import type { ModRef } from '../config/schema.js';
import { walk } from '../config/files.js';

/** Hard link when possible (same volume, no extra disk space), copy otherwise. */
function linkOrCopy(source: string, target: string): void {
  try {
    fs.linkSync(source, target);
  } catch {
    fs.copyFileSync(source, target);
  }
}

/**
 * Mirrors each downloaded mod into the server folder as `@name`, with every path
 * lowercased (the Linux server cannot resolve mixed-case mod files), and installs
 * the mods' signing keys. Mod folders that are no longer configured are removed.
 * Returns the `@name` folder names in the given order.
 */
export function installMods(mods: ModRef[], sourceOf: (id: string) => string, serverDir: string): string[] {
  const keysDir = path.join(serverDir, 'keys');
  fs.mkdirSync(keysDir, { recursive: true });

  const folders = mods.map((mod) => {
    const source = sourceOf(mod.id);
    if (!fs.existsSync(source)) throw new Error(`Mod ${mod.name} (${mod.id}) has not been downloaded`);

    const folder = `@${mod.name}`;
    const target = path.join(serverDir, folder);
    fs.rmSync(target, { recursive: true, force: true });

    for (const relative of walk(source)) {
      const from = path.join(source, relative);
      const to = path.join(target, relative.toLowerCase());
      fs.mkdirSync(path.dirname(to), { recursive: true });
      linkOrCopy(from, to);
      if (relative.toLowerCase().endsWith('.bikey')) fs.copyFileSync(from, path.join(keysDir, path.basename(relative)));
    }
    return folder;
  });

  for (const entry of fs.readdirSync(serverDir)) {
    if (entry.startsWith('@') && !folders.includes(entry)) {
      fs.rmSync(path.join(serverDir, entry), { recursive: true, force: true });
    }
  }
  return folders;
}
