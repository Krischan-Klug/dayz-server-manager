import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from '../errors.js';
import { RUNTIME_FILE } from '../server/housekeeping.js';
import type { ConfigFile, FileComparison, PackagePreview } from '../shared/types.js';

const TEXT_EXTENSIONS = new Set(['.xml', '.json', '.c', '.cfg', '.txt', '.yaml', '.yml', '.ini', '.csv', '.md']);
export const MAX_EDIT_BYTES = 6 * 1024 * 1024;
/** Runtime data the game writes, never config: world state folders and logs and dumps. */
const RUNTIME_FOLDER = /^storage_/;
const MISSIONS = 'mpmissions';
const PROFILES = 'profiles';

/** Relative posix paths of all files below `root`. Symbolic links are left out, also links to folders. */
export function walk(root: string): string[] {
  const found: string[] = [];
  const visit = (dir: string, prefix: string) => {
    for (const name of fs.readdirSync(dir)) {
      const stat = fs.lstatSync(path.join(dir, name));
      if (stat.isFile()) found.push(`${prefix}${name}`);
      else if (stat.isDirectory()) visit(path.join(dir, name), `${prefix}${name}/`);
    }
  };
  if (fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) visit(root, '');
  return found.sort();
}

/** Joins a user-supplied relative path and refuses anything that leaves `root`. */
export function resolveInside(root: string, relative: string): string {
  const base = path.resolve(root);
  const full = path.resolve(base, relative);
  if (!full.startsWith(base + path.sep)) throw new HttpError(400, 'Invalid path');
  return full;
}

/**
 * `resolveInside`, and refuses a path that leads through a symbolic link below `root`. The game
 * can create links in the server folder; following one would read, replace or delete a file
 * elsewhere. Checked on the deepest part of the path that exists. `root` itself may be a link.
 */
export function resolveWithoutLinks(root: string, relative: string): string {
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

/** Writes a file by replacing it, so a link planted in its place is replaced rather than followed. */
function replaceFile(file: string, content: string): void {
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, content);
  fs.renameSync(temp, file);
}

/** Deletes a file and the folders this leaves empty, up to but not including `root`. */
function removeFile(root: string, file: string): void {
  fs.rmSync(file, { force: true });
  const base = path.resolve(root);
  for (let dir = path.dirname(file); dir.startsWith(base + path.sep) && fs.existsSync(dir) && fs.readdirSync(dir).length === 0; dir = path.dirname(dir)) {
    fs.rmdirSync(dir);
  }
}

function copyFile(source: string, target: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
}

const sameContent = (a: string, b: string) => fs.readFileSync(a).equals(fs.readFileSync(b));

const isHidden = (relative: string) =>
  RUNTIME_FILE.test(relative) || relative.split('/').some((part) => RUNTIME_FOLDER.test(part));

const isEditable = (file: string, size: number) =>
  TEXT_EXTENSIONS.has(path.extname(file).toLowerCase()) && size <= MAX_EDIT_BYTES;

/** Files below `folder` of `root`, as paths relative to `root`. */
const filesIn = (root: string, folder: string) => walk(path.join(root, folder)).map((relative) => `${folder}/${relative}`);

/**
 * The server's configuration: one tree of files, with paths relative to the server folder.
 *
 * - `mpmissions/<current mission>/`: an overlay. Our version of a file lives in the content and is
 *   copied over the installation before each start (`apply`), so game updates cannot undo edits.
 *   A file reads as the content's version, else the installed one; writing takes it into the content.
 * - `profiles/`: the files on the server are the truth. Mods write there at runtime, so they are
 *   read and written in place and never copied.
 *
 * Runtime data and other mission folders are not part of the configuration.
 */
export class ConfigFiles {
  constructor(
    /** The content's files, laid out like the server folder */
    private readonly dir: string,
    private readonly serverDir: string,
    /** Paths the last `apply` copied, to remove those that left the content */
    private readonly manifestFile: string,
    private readonly mission: () => string,
  ) {}

  private missionRoot(): string {
    return `${MISSIONS}/${this.mission()}`;
  }

  /** Normalises a path and refuses anything outside the configuration. */
  private area(relative: string): { path: string; inMission: boolean } {
    const clean = path.posix.normalize(relative.replaceAll('\\', '/'));
    const inMission = clean.startsWith(`${this.missionRoot()}/`);
    if (!(inMission || clean.startsWith(`${PROFILES}/`)) || isHidden(clean)) {
      throw new HttpError(400, `${relative}: not a config file of the current mission or profiles/`);
    }
    return { path: clean, inMission };
  }

  /** Where the file the server runs with lies, or null. */
  private locate(relative: string): string | null {
    const { path: clean, inMission } = this.area(relative);
    const roots = inMission ? [this.dir, this.serverDir] : [this.serverDir];
    return roots.map((root) => resolveWithoutLinks(root, clean)).find((candidate) => fs.existsSync(candidate)) ?? null;
  }

  /** The visible profiles/ files on the server. */
  private profileFiles(root = this.serverDir): string[] {
    return filesIn(root, PROFILES).filter((relative) => !isHidden(relative));
  }

  /** The whole tree: the current mission (content and installation) and profiles/. */
  list(): ConfigFile[] {
    const mission = this.missionRoot();
    const found = new Map<string, string>();
    // The content comes after the installation, so its version wins.
    for (const [root, folder] of [[this.serverDir, mission], [this.dir, mission], [this.serverDir, PROFILES]] as const) {
      for (const relative of filesIn(root, folder)) found.set(relative, path.join(root, relative));
    }
    return [...found]
      .filter(([relative]) => !isHidden(relative))
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([relative, file]) => {
        const { size } = fs.statSync(file);
        return { path: relative, size, editable: isEditable(relative, size) };
      });
  }

  read(relative: string): string {
    const file = this.locate(relative);
    if (!file) throw new HttpError(404, 'File not found');
    if (!isEditable(file, fs.statSync(file).size)) throw new HttpError(400, 'File is not editable');
    return fs.readFileSync(file, 'utf8');
  }

  /** Mission files go into the content, profiles/ files straight onto the server. */
  write(relative: string, content: string): void {
    const { path: clean, inMission } = this.area(relative);
    const file = resolveWithoutLinks(inMission ? this.dir : this.serverDir, clean);
    if (!isEditable(file, Buffer.byteLength(content))) throw new HttpError(400, 'File type or size not allowed');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }

  remove(relative: string): void {
    if (!this.removeIfPresent(relative)) throw new HttpError(404, 'File not found');
  }

  /** Deletes a file wherever it is: a mission file from the content and the installation. Returns whether it existed. */
  removeIfPresent(relative: string): boolean {
    const { path: clean, inMission } = this.area(relative);
    let existed = false;
    for (const root of inMission ? [this.dir, this.serverDir] : [this.serverDir]) {
      const file = resolveWithoutLinks(root, clean);
      existed ||= fs.existsSync(file);
      removeFile(root, file);
    }
    return existed;
  }

  /** Text of the file the server runs with, or null. */
  effective(relative: string): string | null {
    const file = this.locate(relative);
    return file ? fs.readFileSync(file, 'utf8') : null;
  }

  /** Text of a file in the installation, as SteamCMD put it there, or null. Any mission, for comparisons. */
  installed(relative: string): string | null {
    const file = resolveWithoutLinks(this.serverDir, relative);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  }

  /** Mission folders below mpmissions/, in the content and in the installation. */
  missions(): string[] {
    const folders = [this.dir, this.serverDir].flatMap((root) => {
      const dir = path.join(root, MISSIONS);
      if (!fs.existsSync(dir)) return [];
      return fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    });
    return [...new Set(folders)].sort();
  }

  /** The spelling under which a path exists when upper and lower case are ignored, or null. */
  findIgnoringCase(relative: string): string | null {
    for (const root of [this.dir, this.serverDir]) {
      let current = root;
      const found: string[] = [];
      for (const part of relative.split('/')) {
        const entries = fs.existsSync(current) ? fs.readdirSync(current) : [];
        const match = entries.find((entry) => entry.toLowerCase() === part.toLowerCase());
        if (!match) break;
        found.push(match);
        current = path.join(current, match);
      }
      if (found.length === relative.split('/').length) return found.join('/');
    }
    return null;
  }

  /**
   * Moves a mission file to another path in the content. A file that so far exists only in the
   * installation is taken over. No copy stays behind at the old path, not even in the installation.
   */
  move(from: string, to: string): void {
    const source = this.locate(from);
    if (!source) throw new HttpError(404, `${from}: file not found`);
    const { path: target, inMission } = this.area(to);
    if (!inMission) throw new HttpError(400, `${to}: not a mission file`);
    copyFile(source, resolveWithoutLinks(this.dir, target));
    this.removeIfPresent(from);
  }

  /** Copies the content's mission files over the installation and deletes those a previous apply left behind. */
  apply(): { copied: number; removed: number } {
    const files = filesIn(this.dir, MISSIONS);
    for (const relative of files) copyFile(path.join(this.dir, relative), resolveWithoutLinks(this.serverDir, relative));

    const current = new Set(files);
    let removed = 0;
    for (const relative of this.previouslyApplied()) {
      if (current.has(relative)) continue;
      const file = this.staleFile(relative);
      if (!file) continue;
      removeFile(this.serverDir, file);
      removed++;
    }
    replaceFile(this.manifestFile, JSON.stringify(files));

    return { copied: files.length, removed };
  }

  /** The paths the last `apply` copied. The game can write the manifest, so it is read with care. */
  private previouslyApplied(): string[] {
    try {
      const list: unknown = JSON.parse(fs.readFileSync(this.manifestFile, 'utf8'));
      return Array.isArray(list) ? list.filter((entry): entry is string => typeof entry === 'string') : [];
    } catch {
      return [];
    }
  }

  /** A mission file a previous apply copied, within the server folder and not through a link; else null. */
  private staleFile(relative: string): string | null {
    if (!relative.startsWith(`${MISSIONS}/`)) return null;
    try {
      return resolveWithoutLinks(this.serverDir, relative);
    } catch {
      return null;
    }
  }

  /** Copies the configuration into `target`, laid out like the server folder: the content's mission files and profiles/ as it is now. */
  snapshot(target: string): void {
    for (const relative of filesIn(this.dir, MISSIONS)) copyFile(path.join(this.dir, relative), path.join(target, relative));
    for (const relative of this.profileFiles()) copyFile(path.join(this.serverDir, relative), path.join(target, relative));
  }

  /** What `restore(source)` would change. profiles/ files are only ever added or changed. */
  diff(source: string): Pick<PackagePreview, 'files' | 'profiles'> {
    const current = new Set(filesIn(this.dir, MISSIONS));
    const next = filesIn(source, MISSIONS);
    const profiles = this.profileFiles(source);
    const onServer = (relative: string) => fs.existsSync(path.join(this.serverDir, relative));
    return {
      files: {
        added: next.filter((file) => !current.has(file)),
        changed: next.filter((file) => current.has(file) && !sameContent(path.join(source, file), path.join(this.dir, file))),
        removed: [...current].filter((file) => !next.includes(file)),
      },
      profiles: {
        added: profiles.filter((file) => !onServer(file)),
        changed: profiles.filter((file) => onServer(file) && !sameContent(path.join(source, file), path.join(this.serverDir, file))),
      },
    };
  }

  /** The current and the `source` version of a text file that both have, for a side-by-side view. */
  compare(source: string, relative: string): FileComparison {
    const clean = path.posix.normalize(relative.replaceAll('\\', '/'));
    if (!(clean.startsWith(`${MISSIONS}/`) || clean.startsWith(`${PROFILES}/`)) || isHidden(clean)) throw new HttpError(400, 'Invalid path');
    const current = resolveWithoutLinks(clean.startsWith(`${MISSIONS}/`) ? this.dir : this.serverDir, clean);
    const next = resolveInside(source, clean);
    const text = (file: string) => {
      if (!fs.existsSync(file)) throw new HttpError(404, 'File not found');
      if (!isEditable(file, fs.statSync(file).size)) throw new HttpError(400, 'File is too large or not text');
      return fs.readFileSync(file, 'utf8');
    };
    return { current: text(current), package: text(next) };
  }

  /**
   * Takes over a configuration laid out like the server folder: its mission files replace the
   * content's; of its profiles/ files, those listed are written onto the server. Other profiles/
   * files stay, since the server's mods and admins created them.
   */
  restore(source: string, profiles: string[]): void {
    const available = new Set(this.profileFiles(source));
    const missing = profiles.find((relative) => !available.has(relative));
    if (missing) throw new HttpError(400, `${missing}: not in the package`);
    fs.rmSync(path.join(this.dir, MISSIONS), { recursive: true, force: true });
    for (const relative of filesIn(source, MISSIONS)) copyFile(path.join(source, relative), path.join(this.dir, relative));
    for (const relative of profiles) copyFile(path.join(source, relative), resolveWithoutLinks(this.serverDir, relative));
  }
}
