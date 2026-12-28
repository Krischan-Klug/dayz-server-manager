import fs from 'node:fs';
import path from 'node:path';
import { copyAtomic, isLeftover, writeAtomic } from '../atomic.js';
import { HttpError } from '../errors.js';
import { resolveInside, walk } from '../paths.js';
import { isGameData, isNativeCode, isRuntimeFile, isWorldFolder, missionDir, MISSIONS, missionPath, PROFILES, STOCK_MISSIONS } from '../server/layout.js';
import type { ConfigFile, FileChange, FileComparison, FileText } from '../shared/types.js';
import { revisionOf } from './store.js';

/** `.map` is the object and trader placement format of mods such as Expansion; the game's own binary `areaflags.map` is far above the size limit */
const TEXT_EXTENSIONS = new Set(['.xml', '.json', '.c', '.cfg', '.txt', '.yaml', '.yml', '.ini', '.csv', '.md', '.map']);
export const MAX_EDIT_BYTES = 6 * 1024 * 1024;
/** Where the current mission folder waits while SteamCMD updates the game: next to mpmissions/, on the same file system. */
const ASIDE = `${MISSIONS}.aside`;

/**
 * `resolveInside`, and refuses a path that leads through a symbolic link below `root`. The game
 * can create links in the server folder; following one would read, replace or delete a file
 * elsewhere. Checked on the deepest part of the path that exists. `root` itself may be a link.
 */
function resolveWithoutLinks(root: string, relative: string): string {
  const file = resolveInside(root, relative);
  const base = path.resolve(root);
  let existing = file;
  while (existing !== base && !fs.lstatSync(existing, { throwIfNoEntry: false })) existing = path.dirname(existing);
  if (existing === base) return file;
  const real = (target: string) => {
    try {
      return fs.realpathSync(target);
    } catch {
      return null;
    }
  };
  if (real(existing) !== path.join(real(base) ?? base, path.relative(base, existing))) {
    throw new HttpError(400, `${relative}: symbolic links are not followed`);
  }
  return file;
}

/** Deletes a file and the folders this leaves empty, up to but not including `root`. */
function removeFile(root: string, file: string): void {
  fs.rmSync(file, { force: true });
  const base = path.resolve(root);
  for (let dir = path.dirname(file); dir.startsWith(base + path.sep) && fs.existsSync(dir) && fs.readdirSync(dir).length === 0; dir = path.dirname(dir)) {
    fs.rmdirSync(dir);
  }
}

const sameContent = (a: string, b: string) => fs.readFileSync(a).equals(fs.readFileSync(b));

/** Runtime data (world state, logs, dumps), native code and leftovers of interrupted writes: never part of the configuration. */
const isHidden = (relative: string) =>
  isRuntimeFile(relative) || isLeftover(relative) || isNativeCode(relative) || relative.split('/').some(isWorldFolder);

const isEditable = (file: string, size: number) =>
  TEXT_EXTENSIONS.has(path.extname(file).toLowerCase()) && size <= MAX_EDIT_BYTES;

/** The content of a text file within the edit limits, null when there is no such file. */
function readText(file: string): string | null {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return null;
  if (!isEditable(file, stat.size)) throw new HttpError(400, `${path.basename(file)} is too large or not a text file`);
  return fs.readFileSync(file, 'utf8');
}

/** Files below `folder` of `root` without runtime data, as paths relative to `root`. */
const filesIn = (root: string, folder: string) =>
  walk(path.join(root, folder))
    .map((relative) => `${folder}/${relative}`)
    .filter((relative) => !isHidden(relative));

/** The files below `folder` of `root` that a config package carries: all but what the game itself keeps in profiles/. */
const packaged = (root: string, folder: string) => filesIn(root, folder).filter((relative) => !isGameData(relative));

const normalize = (relative: string) => path.posix.normalize(relative.replaceAll('\\', '/'));

/**
 * The server's configuration: one tree of files, with paths relative to the server folder: the
 * current mission folder `mpmissions/<mission>/` and `profiles/`. The files on the server are the
 * truth; the manager and mods both edit them in place. Runtime data (world state, logs, dumps) and
 * other mission folders are not part of it.
 */
export class ConfigFiles {
  constructor(
    private readonly serverDir: string,
    private readonly mission: () => string,
  ) {}

  private missionRoot(mission = this.mission()): string {
    return missionPath(mission);
  }

  /**
   * A path of the configuration, normalised, and the folder it belongs to: the current mission,
   * with `anyMission` any mission folder, or profiles/. Refuses everything else, runtime data too.
   */
  private allowed(relative: string, anyMission: boolean): { clean: string; folder: string } {
    const clean = normalize(relative);
    const mission = anyMission ? new RegExp(`^${MISSIONS}/[^/]+`).exec(clean)?.[0] : this.missionRoot();
    const folder = [mission, PROFILES].find((candidate) => candidate !== undefined && clean.startsWith(`${candidate}/`));
    if (!folder || isHidden(clean)) {
      throw new HttpError(400, `${relative}: not a config file of ${anyMission ? 'a mission' : 'the current mission'} or profiles/`);
    }
    return { clean, folder };
  }

  /**
   * Where a file of the configuration lies on the server, and the folder it belongs to (the
   * mission or profiles/). Refuses anything else, and changes to the mission while it is set aside
   * for a game update.
   */
  private locate(relative: string, change = false): { file: string; folder: string } {
    const { clean, folder } = this.allowed(relative, false);
    if (change && folder !== PROFILES) this.ensureMissionInPlace();
    return { file: resolveWithoutLinks(this.serverDir, clean), folder };
  }

  /** Refuses while the mission folder is set aside for a game update. */
  private ensureMissionInPlace(): void {
    if (fs.existsSync(path.join(this.serverDir, ASIDE))) throw new HttpError(409, 'The game is being updated, try again in a moment');
  }

  /** The whole tree: the current mission and profiles/. */
  list(): ConfigFile[] {
    return [this.missionRoot(), PROFILES]
      .flatMap((folder) => filesIn(this.serverDir, folder))
      .sort()
      .map((relative) => {
        const { size } = fs.statSync(path.join(this.serverDir, relative));
        return { path: relative, size, editable: isEditable(relative, size) };
      });
  }

  /** A text file and its revision, which changes with every change of the file, also one by a mod. */
  read(relative: string): FileText {
    const content = readText(this.locate(relative).file);
    if (content === null) throw new HttpError(404, 'File not found');
    return { content, revision: revisionOf(content) };
  }

  /** Where a file of the configuration lies, for a download of any file, also one that is not text or too large to open. */
  fileOf(relative: string): string {
    const { file } = this.locate(relative);
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new HttpError(404, 'File not found');
    return file;
  }

  /**
   * Writes a text file and returns its new revision. A person's save names the revision it was
   * based on, so it never replaces a version it has not seen: a string replaces that revision
   * only, null creates a file that must not exist yet. The manager's own edits, which read and
   * write in one step, leave it out.
   */
  write(relative: string, content: string, revision?: string | null): string {
    const { file } = this.locate(relative, true);
    if (!isEditable(file, Buffer.byteLength(content))) throw new HttpError(400, 'File type or size not allowed');
    if (revision !== undefined) {
      const current = readText(file);
      if (revision === null && current !== null) throw new HttpError(409, `${relative} already exists`);
      if (revision !== null && (current === null || revisionOf(current) !== revision)) {
        throw new HttpError(409, `${relative} was changed on the server since it was opened. Reload it or compare.`, { stale: true });
      }
    }
    writeAtomic(file, content);
    return revisionOf(content);
  }

  remove(relative: string): void {
    if (!this.removeIfPresent(relative)) throw new HttpError(404, 'File not found');
  }

  /** Deletes a file and the folders this leaves empty. Returns whether it existed. */
  removeIfPresent(relative: string): boolean {
    const { file, folder } = this.locate(relative, true);
    const existed = fs.existsSync(file);
    removeFile(path.join(this.serverDir, folder), file);
    return existed;
  }

  /** Text of a file in any mission folder or in profiles/, or null. Other missions serve as reference. */
  text(relative: string): string | null {
    return readText(resolveWithoutLinks(this.serverDir, this.allowed(relative, true).clean));
  }

  /** The names of the files right in a folder of profiles/ or the current mission, sorted; null when there is no such folder. */
  namesIn(relative: string): string[] | null {
    const dir = resolveWithoutLinks(this.serverDir, this.allowed(`${relative}/`, false).clean);
    if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return null;
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && !isLeftover(entry.name))
      .map((entry) => entry.name)
      .sort();
  }

  /** Mission folders below mpmissions/. */
  missions(): string[] {
    const dir = path.join(this.serverDir, MISSIONS);
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  }

  /** The spelling under which a path exists when upper and lower case are ignored, or null. */
  findIgnoringCase(relative: string): string | null {
    let current = this.serverDir;
    const found: string[] = [];
    for (const part of relative.split('/')) {
      const entries = fs.existsSync(current) ? fs.readdirSync(current) : [];
      const match = entries.find((entry) => entry.toLowerCase() === part.toLowerCase());
      if (!match) return null;
      found.push(match);
      current = path.join(current, match);
    }
    return found.join('/');
  }

  /** Moves a file to another path in the mission. */
  move(from: string, to: string): void {
    const source = this.locate(from, true);
    const target = this.locate(to, true);
    if (source.folder === PROFILES || target.folder === PROFILES) throw new HttpError(400, 'Only mission files can be moved');
    if (!fs.existsSync(source.file)) throw new HttpError(404, `${from}: file not found`);
    fs.mkdirSync(path.dirname(target.file), { recursive: true });
    fs.renameSync(source.file, target.file);
    removeFile(path.join(this.serverDir, source.folder), source.file);
  }

  /**
   * Runs `task`, a game install or update through SteamCMD, with the current mission folder set
   * aside, and puts it back afterwards in place of whatever SteamCMD delivered there, so an update
   * cannot replace the files of a mission Steam ships. Without a mission folder, as on a first
   * install, nothing is set aside and the delivered mission is used.
   */
  async keepMission<T>(task: () => Promise<T>): Promise<T> {
    this.putBackMission();
    const folder = resolveWithoutLinks(this.serverDir, this.missionRoot());
    if (fs.lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
      const aside = path.join(this.serverDir, ASIDE);
      fs.mkdirSync(aside);
      fs.renameSync(folder, path.join(aside, this.mission()));
    }
    try {
      return await task();
    } finally {
      this.putBackMission();
    }
  }

  /**
   * Puts a mission folder that was set aside for a game update back, in place of what is there
   * now: after the update, or on boot when the manager stopped in between. Returns the missions put back.
   */
  putBackMission(): string[] {
    const aside = path.join(this.serverDir, ASIDE);
    if (!fs.existsSync(aside)) return [];
    const missions = fs.readdirSync(aside);
    for (const mission of missions) {
      const folder = resolveWithoutLinks(this.serverDir, this.missionRoot(mission));
      fs.rmSync(folder, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(folder), { recursive: true });
      fs.renameSync(path.join(aside, mission), folder);
    }
    fs.rmdirSync(aside);
    return missions;
  }

  /**
   * Copies what a config package carries into `target`, laid out like the server folder: the
   * current mission and profiles/. Refused while the mission is set aside for a game update: the
   * package would lack it, and importing it would remove every file of the mission.
   */
  copyInto(target: string): void {
    this.ensureMissionInPlace();
    for (const relative of [this.missionRoot(), PROFILES].flatMap((folder) => packaged(this.serverDir, folder))) {
      copyAtomic(path.join(this.serverDir, relative), path.join(target, relative));
    }
  }

  /**
   * What taking over all of `source`, a configuration laid out like the server folder, would
   * change, sorted by path. The folder of `mission` would become the source's, so files there are
   * added, changed and removed. profiles/ files are only added or changed: the others are what the
   * server's mods and admins created.
   */
  diff(source: string, mission: string): FileChange[] {
    const changes = (folder: string, removes: boolean): FileChange[] => {
      const current = new Set(packaged(this.serverDir, folder));
      const next = new Set(packaged(source, folder));
      const kindOf = (file: string): FileChange['kind'] | null => {
        if (!current.has(file)) return 'added';
        if (!next.has(file)) return removes ? 'removed' : null;
        return sameContent(path.join(source, file), path.join(this.serverDir, file)) ? null : 'changed';
      };
      return [...new Set([...current, ...next])].sort().flatMap((file) => {
        const kind = kindOf(file);
        return kind ? [{ path: file, kind }] : [];
      });
    };
    return [...changes(this.missionRoot(mission), true), ...changes(PROFILES, false)];
  }

  /**
   * The top-level names of a mission folder that are the game's own, as the installed stock
   * missions other than `mission` have them. What else a mission holds came with mods or by hand.
   */
  gameFiles(mission: string): string[] {
    const names = STOCK_MISSIONS.filter((stock) => stock !== mission).flatMap((stock) => {
      const dir = missionDir(this.serverDir, stock);
      return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    });
    return [...new Set(names)].filter((name) => !isWorldFolder(name)).sort();
  }

  /** The current and the `source` version of a text file that both have, for a side-by-side view. */
  compare(source: string, relative: string): FileComparison {
    const { clean } = this.allowed(relative, true);
    const text = (file: string) => {
      const content = readText(file);
      if (content === null) throw new HttpError(404, 'File not found');
      return content;
    };
    return { current: text(resolveWithoutLinks(this.serverDir, clean)), package: text(resolveInside(source, clean)) };
  }

  /**
   * Takes over the named files of `source`, a configuration laid out like the server folder: the
   * ones it has are written onto the server, and files of the folder of `mission` that it does
   * not have are removed. Nothing in profiles/ is ever removed, and whatever is not named stays as
   * it is, runtime data too.
   */
  restore(source: string, mission: string, paths: string[]): void {
    const folder = this.missionRoot(mission);
    const carried = new Set([folder, PROFILES].flatMap((area) => packaged(source, area)));
    const obsolete = paths.filter((file) => !carried.has(file));
    const foreign = obsolete.find((file) => normalize(file) !== file || !file.startsWith(`${folder}/`) || isHidden(file));
    if (foreign) throw new HttpError(400, `${foreign}: neither in the package nor a file of its mission folder`);
    const root = resolveWithoutLinks(this.serverDir, folder);
    // The new files first, each in one step; only then go the files the package does not have.
    for (const file of paths.filter((candidate) => carried.has(candidate))) copyAtomic(path.join(source, file), resolveWithoutLinks(this.serverDir, file));
    for (const file of obsolete) removeFile(root, resolveWithoutLinks(this.serverDir, file));
  }
}
