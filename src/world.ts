import fs from 'node:fs';
import path from 'node:path';
import type { WipeScope } from './shared/types.js';

/**
 * The world state of a mission: its `storage_<instanceId>` folders below
 * `mpmissions/<mission>/`, which hold everything the game persists, mods' data included.
 */
export const missionDir = (serverDir: string, mission: string) => path.join(serverDir, 'mpmissions', mission);

export const STORAGE_DIR = /^storage_\d+$/;

/** Names of the mission's storage_* folders. */
export function storageDirs(serverDir: string, mission: string): string[] {
  const dir = missionDir(serverDir, mission);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && STORAGE_DIR.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

/** The characters of the players, in each storage folder. */
const PLAYERS_DB = 'players.db';

/**
 * Deletes the world state of a mission: `all` its storage_* folders, `world` everything in them
 * except the characters, `players` the characters only. The game must be stopped.
 */
export function wipeWorld(serverDir: string, mission: string, scope: WipeScope): void {
  for (const folder of storageDirs(serverDir, mission)) {
    const dir = path.join(missionDir(serverDir, mission), folder);
    if (scope === 'all') {
      fs.rmSync(dir, { recursive: true });
      continue;
    }
    for (const entry of fs.readdirSync(dir)) {
      const characters = entry === PLAYERS_DB;
      if (scope === 'players' ? characters : !characters) fs.rmSync(path.join(dir, entry), { recursive: true });
    }
  }
}

/**
 * Moves the world of one mission folder to another, when the target has none yet. Returns
 * whether anything moved.
 */
export function moveWorld(serverDir: string, from: string, to: string): boolean {
  const folders = storageDirs(serverDir, from);
  if (folders.length === 0 || storageDirs(serverDir, to).length > 0) return false;
  fs.mkdirSync(missionDir(serverDir, to), { recursive: true });
  for (const folder of folders) fs.renameSync(path.join(missionDir(serverDir, from), folder), path.join(missionDir(serverDir, to), folder));
  return true;
}
