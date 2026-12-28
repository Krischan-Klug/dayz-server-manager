import fs from 'node:fs';
import path from 'node:path';
import { MAX_EDIT_BYTES, type ConfigFiles } from '../config/files.js';
import { HttpError } from '../errors.js';
import type { RecordEvent } from '../events.js';
import { resolveInside, walk } from '../paths.js';
import { missionPath, STOCK_MISSIONS } from '../server/layout.js';
import { MODS_FOLDER, modTitle } from '../shared/mods.js';
import type { ContentConfig, EconomyFile, EconomyFolder, EconomyOverview, EconomyPreview, LootContent, LootOverview, LootSave, ModRef, ShippedFile, VanillaReport } from '../shared/types.js';
import { ECONOMY_CORE, ENTRY_TAG, fileKind, parseCeFolders, typesFiles, writeCeFolders, type CeFile, type CeFolder, type FileKind } from './core.js';
import { editTypes, parseLists, parseTypes } from './loot.js';
import { mentionedNames, namedBlocks, xmlError } from './xml.js';

const FILE_NAME = /^[\w.-]+\.xml$/;

/** The viewer shows this much of a file; adding it takes the whole file. */
const PREVIEW_CHARS = 400_000;

/** The one folder for economy files that belong to no mod, such as the vanilla types the mission lacked. */
const MISC_FOLDER = 'misc';
/** Folders of a Workshop download that hold game data, not economy files. */
const NOT_ECONOMY = new Set(['addons', 'keys']);

/**
 * A file name as compared within a folder: two names that differ only in case are the same file,
 * as they cannot live side by side on every file system.
 */
const nameKey = (name: string) => name.toLowerCase();

/** The number of named entries of a valid file, where its type has countable ones. */
const entriesOf = (kind: FileKind, content: string): number | null => {
  const tag = kind && 'type' in kind ? ENTRY_TAG[kind.type] : undefined;
  return tag && !xmlError(content) ? namedBlocks(content, tag).size : null;
};

/** The economy folder of a mod, inside the mission. */
const modFolder = (mod: ModRef) => `${MODS_FOLDER}/${mod.name}`;

/** The mission and the mods as one request sees them. */
interface Current {
  mission: string;
  mods: ModRef[];
}

/** Where the files of a moved economy folder are now, and how many. */
interface FolderMoved {
  folder: string;
  count: number;
}

/** The file the missing vanilla types went into, and how many. */
interface VanillaAdded {
  file: string;
  count: number;
}

/**
 * The mission's extra economy files, as registered in cfgeconomycore.xml. That file is the
 * single source of truth: this class only reads it and edits its `<ce>` blocks.
 */
export class Economy {
  /**
   * What each XML file of a Workshop download is, by its path. Telling it means reading the whole
   * file, so it is read again only when the file's modification time or size changed.
   */
  private readonly kinds = new Map<string, { stamp: string; kind: FileKind; entries: number | null }>();

  constructor(
    private readonly files: ConfigFiles,
    private readonly content: () => ContentConfig,
    /** Where a mod's Workshop download lies */
    private readonly modDir: (id: string) => string,
    /** Stores the content as it is now, without a restart note: marking a file as not used changes nothing the game reads */
    private readonly saveContent: (content: ContentConfig) => void,
  ) {}

  private current(): Current {
    const { mission, mods, serverMods } = this.content();
    return { mission, mods: [...mods, ...serverMods] };
  }

  private readCore(mission: string): string {
    const core = this.files.text(missionPath(mission, ECONOMY_CORE));
    if (core === null) throw new HttpError(409, 'The mission has no cfgeconomycore.xml yet. Install the server first.');
    return core;
  }

  /**
   * The one way this class changes the registration, in two steps. The call works out the next
   * cfgeconomycore.xml, so a registration the manager cannot write is refused while the mission is
   * still untouched; every change makes it before its first write. The returned function writes it.
   */
  private registration(mission: string, core: string, folders: CeFolder[]): () => void {
    const next = writeCeFolders(core, folders);
    return () => void this.files.write(missionPath(mission, ECONOMY_CORE), next);
  }

  private mod({ mods }: Current, id: string): ModRef {
    const mod = mods.find((candidate) => candidate.id === id);
    if (!mod) throw new HttpError(404, 'The mod is not in the mod list');
    return mod;
  }

  private describe(mission: string, folder: string, file: CeFile): EconomyFile {
    const relative = missionPath(mission, folder, file.name);
    const content = this.files.text(relative);
    const tag = ENTRY_TAG[file.type];
    return { ...file, path: relative, exists: content !== null, entries: content !== null && tag ? namedBlocks(content, tag).size : null };
  }

  /**
   * The registered files by owner: every mod of the mod list with what its download ships, the
   * misc folder, and every other registered folder; with the vanilla comparison.
   */
  overview(): EconomyOverview {
    const { mission, mods } = this.current();
    const registered = parseCeFolders(this.readCore(mission));
    const folderOf = (folder: string): EconomyFolder => ({
      folder,
      files: registered.filter((entry) => entry.folder === folder).flatMap((entry) => entry.files.map((file) => this.describe(mission, folder, file))),
    });

    const seen = new Set<string>();
    const owned = mods.map((mod) => {
      const own = folderOf(modFolder(mod));
      const download = this.shipped(mod.id, seen);
      const nameOf = (file: { path: string }) => nameKey(path.posix.basename(file.path));
      const shippedNames = new Set(download.map(nameOf));
      const added = new Set(own.files.map((file) => nameKey(file.name)));
      // A list of the server's own: loaded, present, and not a file of the download under its name.
      const ownTypes = new Set(own.files.filter((file) => file.exists && !shippedNames.has(nameKey(file.name))).map((file) => file.type));
      const unused = new Set(mod.unusedEconomyFiles);
      const shipped = download
        .filter((file) => !added.has(nameOf(file)))
        .map((file): ShippedFile => ('type' in file ? { ...file, unused: unused.has(file.path), replaced: ownTypes.has(file.type) } : { ...file, unused: unused.has(file.path) }));
      return { id: mod.id, title: modTitle(mod), ...own, shipped };
    });
    for (const file of this.kinds.keys()) if (!seen.has(file)) this.kinds.delete(file);

    const sorted = new Set([MISC_FOLDER, ...owned.map((mod) => mod.folder)]);
    const unsorted = [...new Set(registered.map((entry) => entry.folder))].filter((folder) => !sorted.has(folder)).map(folderOf);
    return { mods: owned, misc: folderOf(MISC_FOLDER), unsorted, vanilla: this.vanillaReport(mission, registered) };
  }

  /**
   * The paths, inside the mod's download, of its economy files that are shipped but not loaded:
   * not added, not marked as not used, and not replaced by the server's own list of that type.
   * The same set the Overview banner counts; download alerts use its newly shipped subset.
   */
  unloaded(id: string): string[] {
    const { mission, mods } = this.current();
    const mod = this.mod({ mission, mods }, id);
    const folders = parseCeFolders(this.readCore(mission));
    const folder = modFolder(mod);
    const added = new Set(folders.filter((entry) => entry.folder === folder).flatMap((entry) => entry.files.map((file) => nameKey(file.name))));
    const download = this.shipped(id, new Set());
    const nameOf = (file: { path: string }) => nameKey(path.posix.basename(file.path));
    const shippedNames = new Set(download.map(nameOf));
    const own = folders
      .filter((entry) => entry.folder === folder)
      .flatMap((entry) => entry.files)
      .filter((file) => this.files.text(missionPath(mission, folder, file.name)) !== null && !shippedNames.has(nameKey(file.name)));
    const ownTypes = new Set(own.map((file) => file.type));
    const unused = new Set(mod.unusedEconomyFiles);
    return download
      .filter((file) => !added.has(nameOf(file)))
      .filter((file) => !unused.has(file.path))
      .filter((file) => !('type' in file && ownTypes.has(file.type)))
      .map((file) => file.path);
  }

  /**
   * Captures the economy paths before SteamCMD touches the download, then reports only newly
   * shipped files still waiting for a decision once that mod has downloaded successfully.
   * The initial scan does not need the mission (it may not exist on a first game install).
   */
  watchDownload(id: string, firstInstall: boolean, record: RecordEvent): () => void {
    const before = new Set(firstInstall ? [] : this.shipped(id, new Set()).map((file) => file.path));
    return () => {
      const files = this.unloaded(id).filter((file) => !before.has(file));
      if (files.length === 0) return;
      const mod = this.mod(this.current(), id);
      record(
        'economy-files',
        `${modTitle(mod)} ${firstInstall ? 'ships' : 'update ships'} ${files.length} new economy ${files.length === 1 ? 'file' : 'files'} not loaded yet`,
        { mods: [id], files },
      );
    };
  }

  /** The folder files go into: a mod's, or misc for a mod id of null. */
  private target(current: Current, modId: string | null): { folder: string; title: string } {
    if (modId === null) return { folder: MISC_FOLDER, title: 'Misc' };
    const mod = this.mod(current, modId);
    return { folder: modFolder(mod), title: modTitle(mod) };
  }

  /** Economy files in a mod's Workshop download, nothing while it is not downloaded. Notes each file looked at in `seen`. */
  private shipped(id: string, seen: Set<string>): ({ path: string } & ({ type: string; entries: number | null } | { mergeInto: string }))[] {
    const dir = this.modDir(id);
    return walk(dir)
      .filter((relative) => relative.toLowerCase().endsWith('.xml'))
      .filter((relative) => !relative.split('/').slice(0, -1).some((part) => NOT_ECONOMY.has(part.toLowerCase())))
      .flatMap((relative) => {
        const file = path.join(dir, relative);
        seen.add(file);
        const { kind, entries } = this.kindOf(file);
        if (!kind) return [];
        return [{ path: relative, ...('type' in kind ? { type: kind.type, entries } : kind) }];
      });
  }

  private kindOf(file: string): { kind: FileKind; entries: number | null } {
    const { mtimeMs, size } = fs.statSync(file);
    const stamp = `${mtimeMs}:${size}`;
    const known = this.kinds.get(file);
    if (known?.stamp === stamp) return known;
    const content = size <= MAX_EDIT_BYTES ? fs.readFileSync(file, 'utf8') : null;
    const kind = content === null ? null : fileKind(content);
    const read = { stamp, kind, entries: content === null ? null : entriesOf(kind, content) };
    this.kinds.set(file, read);
    return read;
  }

  /** Copies a file from a mod's Workshop download into its economy folder and registers it. */
  addShipped(id: string, relative: string): { type: string; title: string } {
    const current = this.current();
    const mod = this.mod(current, id);
    const source = resolveInside(this.modDir(id), relative);
    if (!fs.existsSync(source)) throw new HttpError(404, 'File not found');
    if (fs.statSync(source).size > MAX_EDIT_BYTES) throw new HttpError(400, 'File is too large');
    const type = this.add(current.mission, modFolder(mod), path.basename(source), fs.readFileSync(source, 'utf8'));
    return { type, title: modTitle(mod) };
  }

  /**
   * Marks a file of a mod's Workshop download as not used, or as used again. The mark is kept on
   * the mod in content.yaml, so it goes with the config. Returns the mod's title.
   */
  setUnused(id: string, relative: string, unused: boolean): string {
    const content = this.content();
    const mod = [...content.mods, ...content.serverMods].find((candidate) => candidate.id === id);
    if (!mod) throw new HttpError(404, 'The mod is not in the mod list');
    if (unused) {
      if (!relative.toLowerCase().endsWith('.xml')) throw new HttpError(400, 'Only XML files can be marked');
      if (!fs.existsSync(resolveInside(this.modDir(id), relative))) throw new HttpError(404, 'File not found');
    }
    const marked = new Set(mod.unusedEconomyFiles);
    if (unused) marked.add(relative);
    else marked.delete(relative);
    if (marked.size > 0) mod.unusedEconomyFiles = [...marked].sort();
    else delete mod.unusedEconomyFiles;
    this.saveContent(content);
    return modTitle(mod);
  }

  /**
   * Stores a new economy file in a mod's folder, or in misc for a mod id of null, and registers it.
   * Returns the detected type and the folder.
   */
  addFile(modId: string | null, name: string, content: string): { type: string; folder: string } {
    const current = this.current();
    const { folder } = this.target(current, modId);
    return { type: this.add(current.mission, folder, name, content), folder };
  }

  /**
   * Everything that decides whether a file can be added, short of writing it: throws what refuses
   * it. Returns its type and the write of its registration, which is the only part that changes anything.
   */
  private admit(mission: string, folder: string, name: string, content: string): { type: string; register: () => void } {
    if (!FILE_NAME.test(name)) throw new HttpError(400, `${name}: expected an .xml file name without spaces`);
    const problem = xmlError(content);
    if (problem) throw new HttpError(400, `${name} is not valid XML (line ${problem.line}: ${problem.message})`);

    const kind = fileKind(content);
    if (!kind) throw new HttpError(400, `${name} is not an economy file the game can load`);
    if ('mergeInto' in kind) {
      throw new HttpError(400, `${name} cannot be loaded as a separate file. Merge its entries into ${kind.mergeInto} by hand.`);
    }

    const core = this.readCore(mission);
    const folders = parseCeFolders(core);
    // Never replaced: the file there may hold the server's own values. It is edited in the files instead.
    if (this.taken(mission, folders, folder, name)) throw new HttpError(409, `${folder}/${name} already exists. Edit or remove that file first.`);
    const target = folders.find((entry) => entry.folder === folder) ?? { folder, files: [] };
    if (!folders.includes(target)) folders.push(target);
    target.files = [...target.files, { name, type: kind.type }];
    return { type: kind.type, register: this.registration(mission, core, folders) };
  }

  private add(mission: string, folder: string, name: string, content: string): string {
    const { type, register } = this.admit(mission, folder, name, content);
    // The file before its registration: the game never finds a file registered that is not there.
    this.files.write(missionPath(mission, folder, name), content);
    register();
    return type;
  }

  /** What a file holds and whether adding it would work, for the viewer; nothing is written. */
  private describeNew(current: Current, folder: string, name: string, content: string): EconomyPreview {
    const kind = fileKind(content);
    let refusal: string | null = null;
    try {
      this.admit(current.mission, folder, name, content);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      refusal = error.message;
    }
    return {
      name,
      kind,
      entries: entriesOf(kind, content),
      refusal,
      size: Buffer.byteLength(content),
      text: content.slice(0, PREVIEW_CHARS),
      truncated: content.length > PREVIEW_CHARS,
    };
  }

  /** A file of a mod's Workshop download as it would be added to the mod's folder, with what refuses it. */
  previewShipped(id: string, relative: string): EconomyPreview {
    const current = this.current();
    const mod = this.mod(current, id);
    if (!relative.toLowerCase().endsWith('.xml')) throw new HttpError(400, 'Only XML files can be previewed');
    const source = resolveInside(this.modDir(id), relative);
    if (!fs.existsSync(source)) throw new HttpError(404, 'File not found');
    if (fs.statSync(source).size > MAX_EDIT_BYTES) throw new HttpError(400, 'File is too large');
    return this.describeNew(current, modFolder(mod), path.basename(source), fs.readFileSync(source, 'utf8'));
  }

  /** A file about to be uploaded into a mod's folder, or into misc for a mod id of null, with what refuses it. */
  previewFile(modId: string | null, name: string, content: string): EconomyPreview {
    const current = this.current();
    const { folder } = this.target(current, modId);
    return this.describeNew(current, folder, name, content);
  }

  /** A file of that name (see `nameKey`) is registered in the folder or lies there. */
  private taken(mission: string, folders: CeFolder[], folder: string, name: string): boolean {
    const registered = folders.some((entry) => entry.folder === folder && entry.files.some((file) => nameKey(file.name) === nameKey(name)));
    return registered || this.files.findIgnoringCase(missionPath(mission, folder, name)) !== null;
  }

  /** Unregisters an economy file and deletes it. */
  removeFile(folder: string, name: string): void {
    const { mission } = this.current();
    const core = this.readCore(mission);
    const folders = parseCeFolders(core);
    const target = folders.find((entry) => entry.folder === folder);
    if (!target?.files.some((file) => file.name === name)) throw new HttpError(404, 'File is not registered');
    target.files = target.files.filter((file) => file.name !== name);
    const unregister = this.registration(mission, core, folders);

    // The registration before its file, for the same reason as in `add`.
    unregister();
    this.files.removeIfPresent(missionPath(mission, folder, name));
  }

  /**
   * Moves every file of a registered folder into a mod's folder, or into misc for a mod id of null,
   * and registers them there, with their types and in their order. The emptied folder and its
   * `<ce>` block go away. Nothing is changed when a file of that name is already in the target
   * folder, or when a move fails.
   */
  moveFolder(from: string, modId: string | null): FolderMoved {
    const current = this.current();
    const { mission } = current;
    const { folder: to, title } = this.target(current, modId);
    const core = this.readCore(mission);
    const folders = parseCeFolders(core);
    const sources = folders.filter((entry) => entry.folder === from);
    if (sources.length === 0) throw new HttpError(404, 'The folder is not registered');
    if (from === to) throw new HttpError(400, `${from} already is the folder of ${title}`);

    const moving = sources.flatMap((entry) => entry.files);
    const names = [...new Set(moving.map((file) => file.name))];
    const target = folders.find((entry) => entry.folder === to);
    const clashes = names.filter((name) => this.taken(mission, folders, to, name));
    if (clashes.length > 0) throw new HttpError(409, `Already in ${to}: ${clashes.join(', ')}`);

    // A registered file that does not exist only changes its registration.
    const present = names.filter((name) => this.files.findIgnoringCase(missionPath(mission, from, name)) === missionPath(mission, from, name));
    const destination = target ?? sources[0]!;
    for (const source of sources) source.files = [];
    destination.folder = to;
    destination.files = [...destination.files, ...moving];
    const register = this.registration(mission, core, folders);

    const moved: string[] = [];
    try {
      for (const name of present) {
        this.files.move(missionPath(mission, from, name), missionPath(mission, to, name));
        moved.push(name);
      }
      register();
    } catch (error) {
      for (const name of moved) this.files.move(missionPath(mission, to, name), missionPath(mission, from, name));
      throw error;
    }
    return { folder: to, count: names.length };
  }

  /**
   * Names of all loot types the mission knows: db/types.xml plus every registered types file,
   * lowercased. A type that is commented out counts too: it was left out on purpose, for instance
   * because the game does not accept it, and must not be offered as missing again.
   */
  private ownTypes(mission: string, folders: CeFolder[]): Set<string> {
    const names = typesFiles(folders).flatMap((file) => mentionedNames(this.files.text(missionPath(mission, file)) ?? '', 'type'));
    return new Set(names.map((name) => name.toLowerCase()));
  }

  /**
   * Loot types of the installed stock missions (all but our own) that the mission does not define,
   * each with its definition from the first stock mission that has it.
   */
  private vanillaTypes(mission: string, folders: CeFolder[]): { references: string[]; missing: Map<string, { name: string; block: string }> } {
    const own = this.ownTypes(mission, folders);
    const references: string[] = [];
    const missing = new Map<string, { name: string; block: string }>();
    for (const stock of STOCK_MISSIONS.filter((candidate) => candidate !== mission)) {
      const types = this.files.text(missionPath(stock, 'db', 'types.xml'));
      if (types === null) continue;
      references.push(stock);
      for (const [name, block] of namedBlocks(types, 'type')) {
        const key = name.toLowerCase();
        if (!own.has(key) && !missing.has(key)) missing.set(key, { name, block });
      }
    }
    return { references, missing };
  }

  /** Loot types of the installed game version that this mission does not define. */
  private vanillaReport(mission: string, folders: CeFolder[]): VanillaReport {
    const { references, missing } = this.vanillaTypes(mission, folders);
    return { references, missing: [...missing.values()].map((type) => type.name).sort() };
  }

  /** Adds the missing vanilla types, with their vanilla values, as a new file in misc named by the date. */
  addMissingVanilla(): VanillaAdded {
    const { mission } = this.current();
    const folders = parseCeFolders(this.readCore(mission));
    const { references, missing } = this.vanillaTypes(mission, folders);
    if (references.length === 0) throw new HttpError(409, 'No stock mission is installed to compare with');
    if (missing.size === 0) throw new HttpError(409, 'No vanilla types are missing');
    const date = new Date().toLocaleDateString('sv-SE');
    let name = `vanilla_types_${date}.xml`;
    for (let count = 2; this.taken(mission, folders, MISC_FOLDER, name); count++) name = `vanilla_types_${date}_${count}.xml`;
    const blocks = [...missing.values()].map((type) => `\t${type.block}`);
    this.add(mission, MISC_FOLDER, name, `<types>\n${blocks.join('\n')}\n</types>\n`);
    return { file: `${MISC_FOLDER}/${name}`, count: missing.size };
  }

  /** The types files the mission loads that exist, and the names cfglimitsdefinition.xml defines for them. */
  lootOverview(): LootOverview {
    const { mission } = this.current();
    const files = this.lootFiles(mission).flatMap(({ name, path: file }) => {
      const text = this.files.text(file);
      return text === null ? [] : [{ path: file, name, entries: parseTypes(text).types.length }];
    });
    return { files, lists: parseLists(this.files.text(missionPath(mission, 'cfglimitsdefinition.xml')) ?? '') };
  }

  /** `db/types.xml` and every registered types file, each once, with its path relative to the server folder. */
  private lootFiles(mission: string): { name: string; path: string }[] {
    const names = [...new Set(typesFiles(parseCeFolders(this.readCore(mission))))];
    return names.map((name) => ({ name, path: missionPath(mission, name) }));
  }

  /** The text and revision of a types file of `lootOverview`; any other path is refused. */
  private lootText(path: string): { content: string; revision: string } {
    if (!this.lootFiles(this.current().mission).some((file) => file.path === path)) throw new HttpError(404, `${path} is not a types file of the mission`);
    return this.files.read(path);
  }

  lootTypes(path: string): LootContent {
    const { content, revision } = this.lootText(path);
    return { revision, ...parseTypes(content) };
  }

  /** Applies a save to a types file and answers it as it is now, with how many types changed, were added and removed. */
  saveLoot({ path, revision, set, remove }: LootSave): { content: LootContent; changed: number; added: number; removed: number } {
    const { content } = this.lootText(path);
    const known = new Set(parseTypes(content).types.map((type) => type.name));
    const next = editTypes(content, set, remove);
    this.files.write(path, next, revision);
    return {
      content: this.lootTypes(path),
      changed: set.filter((type) => known.has(type.name)).length,
      added: set.filter((type) => !known.has(type.name)).length,
      removed: remove.filter((name) => known.has(name)).length,
    };
  }
}
