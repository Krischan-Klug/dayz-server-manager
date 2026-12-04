// How the game lays out its server folder: where the mission, the world state, mods' data and the
// player lists lie, and which files there are never configuration. The one place that spells
// these out; paths are relative to the server folder, with `/`, unless they take `serverDir`.
import fs from 'node:fs';
import path from 'node:path';

/** The game server's executable: there once the game is installed. */
export const GAME_BINARY = 'DayZServer';
/** The folder of all mission folders. */
export const MISSIONS = 'mpmissions';
/** The game's profile folder: logs, dumps and what mods keep there, config and data. */
export const PROFILES = 'profiles';
/** BattlEye's folder: its config, which every start writes, and its ban list. */
export const BATTLEYE = 'battleye';

/** The missions SteamCMD installs with the server, in the order they serve as vanilla reference. */
export const STOCK_MISSIONS = ['dayzOffline.chernarusplus', 'dayzOffline.enoch', 'dayzOffline.sakhal', 'dayzOffline.nasdara'];

/** `mpmissions/<mission>/<parts>`: a path in a mission folder, relative to the server folder. */
export const missionPath = (mission: string, ...parts: string[]) => [MISSIONS, mission, ...parts].join('/');

/** Where a mission folder lies. */
export const missionDir = (serverDir: string, mission: string) => path.join(serverDir, MISSIONS, mission);

/** Where profiles/ lies. */
export const profilesDir = (serverDir: string) => path.join(serverDir, PROFILES);

/**
 * Whether a folder of a mission, by its name, holds world state: the game persists everything,
 * mods' data included, in `storage_<instanceId>`. Every `storage_*` folder counts, also one kept
 * under another ending, so a folder is either world or configuration, never neither.
 */
export const isWorldFolder = (name: string) => name.startsWith('storage_');

/** Names of the mission's world folders. */
export function worldFolders(serverDir: string, mission: string): string[] {
  const dir = missionDir(serverDir, mission);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && isWorldFolder(entry.name))
    .map((entry) => entry.name)
    .sort();
}

/** The player lists the game and BattlEye keep in the server folder. */
export const ACCESS_FILES = {
  /** The game's own ban list; the manager bans through BattlEye and only backs this one up */
  bans: 'ban.txt',
  whitelist: 'whitelist.txt',
  priority: 'priority.txt',
  battlEyeBans: `${BATTLEYE}/bans.txt`,
} as const;

const RUNTIME_FILE = /\.(log|rpt|adm|mdmp)$/i;
/** Logs and dumps the game and mods write at runtime, by name. Never configuration, never worth keeping long. */
export const isRuntimeFile = (relative: string) => RUNTIME_FILE.test(relative);

const GAME_DATA = ['DataCache', 'users'].map((folder) => `${PROFILES}/${folder}/`);
/**
 * What the game itself keeps in profiles/ besides logs and dumps: its cache and its own profile.
 * Every server writes its own, so a config package leaves them out; everything else in profiles/
 * is a mod's and travels with the configuration, settings and data alike.
 */
export const isGameData = (relative: string) => GAME_DATA.some((folder) => relative.startsWith(folder));

const NATIVE_CODE = /\.(so|dll|exe|dylib|sh|bat|cmd|ps1|msi|scr|com)(\.\d+)*$/i;
/**
 * Native code and scripts, by name. Never configuration: no mod keeps such files in profiles/ or
 * the mission, and one brought in by a config package or a backup could be loaded by the game.
 * Archives refuse them, the configuration leaves them out.
 */
export const isNativeCode = (relative: string) => NATIVE_CODE.test(relative);
