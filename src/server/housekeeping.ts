import fs from 'node:fs';
import path from 'node:path';

/** Logs and dumps the game and mods write at runtime. Never configuration, never worth keeping long. */
export const RUNTIME_EXTENSIONS = ['log', 'rpt', 'adm', 'mdmp'];
export const RUNTIME_FILE = new RegExp(`\\.(${RUNTIME_EXTENSIONS.join('|')})$`, 'i');
/** The game writes one of these into the server folder on every start. */
const ROOT_LOG = /^error_.*\.log$/i;

/** Files of one kind share a name pattern: the same name with other numbers, e.g. a timestamp. */
const kindOf = (file: string) => `${path.dirname(file)}/${path.basename(file).replace(/\d+/g, '#')}`;

function runtimeFiles(serverDir: string): string[] {
  const profiles = path.join(serverDir, 'profiles');
  const inProfiles = fs.existsSync(profiles)
    ? fs
        .readdirSync(profiles, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && RUNTIME_FILE.test(entry.name))
        .map((entry) => path.join(entry.parentPath, entry.name))
    : [];
  const inRoot = fs.existsSync(serverDir)
    ? fs
        .readdirSync(serverDir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && ROOT_LOG.test(entry.name))
        .map((entry) => path.join(serverDir, entry.name))
    : [];
  return [...inProfiles, ...inRoot];
}

/**
 * Deletes old logs and dumps in profiles/ and the server folder's `error_*.log`: of every kind of
 * file, the newest `keep` by modification time stay. Returns how many files were deleted.
 */
export function pruneLogs(serverDir: string, keep: number): number {
  const kinds = new Map<string, { file: string; mtimeMs: number }[]>();
  for (const file of runtimeFiles(serverDir)) {
    const files = kinds.get(kindOf(file)) ?? [];
    files.push({ file, mtimeMs: fs.statSync(file).mtimeMs });
    kinds.set(kindOf(file), files);
  }
  let deleted = 0;
  for (const files of kinds.values()) {
    for (const { file } of files.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(keep)) {
      fs.rmSync(file, { force: true });
      deleted++;
    }
  }
  return deleted;
}
