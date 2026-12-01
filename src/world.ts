import fs from 'node:fs';
import path from 'node:path';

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
