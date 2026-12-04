import fs from 'node:fs';
import path from 'node:path';
import { missionDir, worldFolders } from '../server/layout.js';
import type { WipeScope } from '../shared/types.js';

// The world state of a mission: its world folders (see `isWorldFolder`), which hold everything the
// game persists, mods' data included.

/** The characters of the players, in each world folder. */
const PLAYERS_DB = 'players.db';

/**
 * Deletes the world state of a mission: `all` its world folders, `world` everything in them
 * except the characters, `players` the characters only. The game must be stopped.
 */
export function wipeWorld(serverDir: string, mission: string, scope: WipeScope): void {
  for (const folder of worldFolders(serverDir, mission)) {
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
  const folders = worldFolders(serverDir, from);
  if (folders.length === 0 || worldFolders(serverDir, to).length > 0) return false;
  fs.mkdirSync(missionDir(serverDir, to), { recursive: true });
  for (const folder of folders) fs.renameSync(path.join(missionDir(serverDir, from), folder), path.join(missionDir(serverDir, to), folder));
  return true;
}
