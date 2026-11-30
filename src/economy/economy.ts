import fs from 'node:fs';
import path from 'node:path';
import { MAX_EDIT_BYTES, resolveInside, walk, type ConfigFiles } from '../config/files.js';
import type { ContentConfig, ModRef } from '../config/schema.js';
import { HttpError } from '../errors.js';
import type { EconomyFile, EconomyGroup, EconomyOverview, ShippedFile, VanillaReport } from '../shared/types.js';
import { ENTRY_TAG, fileKind, parseCeFolders, writeCeFolders, type CeFile, type CeFolder } from './core.js';
import { mentionedNames, namedBlocks, xmlError } from './xml.js';

const FOLDER = /^[\w-]+(\/[\w-]+)*$/;
const FILE_NAME = /^[\w.-]+\.xml$/;

/** Stock missions SteamCMD installs with the server, in the order they serve as vanilla reference. */
const STOCK_MISSIONS = ['dayzOffline.chernarusplus', 'dayzOffline.enoch', 'dayzOffline.sakhal', 'dayzOffline.nasdara'];
/** Folder that receives vanilla types the mission does not have yet. */
const VANILLA_FOLDER = 'vanilla';
/** Folders of a Workshop download that hold game data, not economy files. */
const NOT_ECONOMY = new Set(['addons', 'keys']);

/** The economy folder of a mod, inside the mission. */
const modFolder = (mod: ModRef) => `mods/${mod.name}`;

/**
 * The mission's extra economy files, as registered in cfgeconomycore.xml. That file is the
 * single source of truth: this class only reads it and edits its `<ce>` blocks.
 */
export class Economy {
  constructor(
    private readonly files: ConfigFiles,
    private readonly content: () => ContentConfig,
    /** Where a mod's Workshop download lies */
    private readonly modDir: (id: string) => string,
  ) {}

  private path(...parts: string[]): string {
    return ['mpmissions', this.content().mission, ...parts].join('/');
  }

  private readCore(): string {
    const core = this.files.effective(this.path('cfgeconomycore.xml'));
    if (core === null) throw new HttpError(409, 'The mission has no cfgeconomycore.xml yet. Install the server first.');
    return core;
  }

  private saveFolders(folders: CeFolder[]): void {
    this.files.write(this.path('cfgeconomycore.xml'), writeCeFolders(this.readCore(), folders));
  }

  private mods(): ModRef[] {
    const { mods, serverMods } = this.content();
    return [...mods, ...serverMods];
  }

  private mod(id: string): ModRef {
    const mod = this.mods().find((candidate) => candidate.id === id);
    if (!mod) throw new HttpError(404, 'The mod is not in the mod list');
    return mod;
  }

  private describe(folder: string, file: CeFile): EconomyFile {
    const content = this.files.effective(this.path(folder, file.name));
    const tag = ENTRY_TAG[file.type];
    return {
      folder,
      ...file,
      path: this.path(folder, file.name),
      exists: content !== null,
      entries: content !== null && tag ? namedBlocks(content, tag).size : null,
    };
  }

  /** Every mod with its folder, then every other registered folder, and the files registered in them. */
  overview(): EconomyOverview {
    const registered = parseCeFolders(this.readCore());
    const filesIn = (folder: string) => registered.filter((entry) => entry.folder === folder).flatMap((entry) => entry.files);

    const mods = this.mods().map((mod): EconomyGroup => {
      const folder = modFolder(mod);
      const added = new Set(filesIn(folder).map((file) => file.name));
      const shipped = this.shipped(mod.id).filter((file) => !added.has(path.posix.basename(file.path)));
      return { folder, title: mod.title ?? mod.name, modId: mod.id, shipped };
    });
    const modFolders = new Set(mods.map((group) => group.folder));
    const others = [...new Set(registered.map((entry) => entry.folder))]
      .filter((folder) => !modFolders.has(folder))
      .map((folder): EconomyGroup => ({ folder, title: folder, modId: null, shipped: [] }));

    const groups = [...mods, ...others];
    return { groups, files: groups.flatMap(({ folder }) => filesIn(folder).map((file) => this.describe(folder, file))) };
  }

  /** Economy files in a mod's Workshop download, nothing while it is not downloaded. */
  private shipped(id: string): ShippedFile[] {
    const dir = this.modDir(id);
    return walk(dir)
      .filter((relative) => relative.toLowerCase().endsWith('.xml'))
      .filter((relative) => !relative.split('/').slice(0, -1).some((part) => NOT_ECONOMY.has(part.toLowerCase())))
      .filter((relative) => fs.statSync(path.join(dir, relative)).size <= MAX_EDIT_BYTES)
      .flatMap((relative) => {
        const kind = fileKind(fs.readFileSync(path.join(dir, relative), 'utf8'));
        return kind ? [{ path: relative, ...kind }] : [];
      });
  }

  /** Copies a file from a mod's Workshop download into its economy folder and registers it. */
  addShipped(id: string, relative: string): string {
    const mod = this.mod(id);
    const source = resolveInside(this.modDir(id), relative);
    if (!fs.existsSync(source)) throw new HttpError(404, 'File not found');
    if (fs.statSync(source).size > MAX_EDIT_BYTES) throw new HttpError(400, 'File is too large');
    return this.addFile(modFolder(mod), path.basename(source), fs.readFileSync(source, 'utf8'));
  }

  /** Stores an economy file in the given folder and registers it. Returns the detected type. */
  addFile(folder: string, name: string, content: string): string {
    if (!FOLDER.test(folder)) throw new HttpError(400, 'Folder: letters, digits, - and _ only');
    if (!FILE_NAME.test(name)) throw new HttpError(400, `${name}: expected an .xml file name without spaces`);
    const problem = xmlError(content);
    if (problem) throw new HttpError(400, `${name} is not valid XML (line ${problem.line}: ${problem.message})`);

    const kind = fileKind(content);
    if (!kind) throw new HttpError(400, `${name} is not an economy file the game can load`);
    if ('mergeInto' in kind) {
      throw new HttpError(400, `${name} cannot be loaded as a separate file. Merge its entries into ${kind.mergeInto} by hand.`);
    }

    const folders = parseCeFolders(this.readCore());
    const target = folders.find((entry) => entry.folder === folder) ?? { folder, files: [] };
    if (!folders.includes(target)) folders.push(target);
    target.files = [...target.files.filter((file) => file.name !== name), { name, type: kind.type }];

    this.files.write(this.path(folder, name), content);
    this.saveFolders(folders);
    return kind.type;
  }

  /** Unregisters an economy file and deletes it, from the content and the installation. */
  removeFile(folder: string, name: string): void {
    const folders = parseCeFolders(this.readCore());
    const target = folders.find((entry) => entry.folder === folder);
    if (!target?.files.some((file) => file.name === name)) throw new HttpError(404, 'File is not registered');
    target.files = target.files.filter((file) => file.name !== name);

    this.saveFolders(folders);
    this.files.removeIfPresent(this.path(folder, name));
  }

  /**
   * Moves every file of a registered folder into a mod's folder and registers them there, with
   * their types and in their order. The emptied folder and its `<ce>` block go away. Nothing is
   * changed when a file of that name is already in the mod's folder.
   */
  moveFolder(from: string, modId: string): { folder: string; count: number } {
    const mod = this.mod(modId);
    const to = modFolder(mod);
    const folders = parseCeFolders(this.readCore());
    const sources = folders.filter((entry) => entry.folder === from);
    if (sources.length === 0) throw new HttpError(404, 'The folder is not registered');
    if (from === to) throw new HttpError(400, `${from} already is the folder of ${mod.title ?? mod.name}`);

    const moving = sources.flatMap((entry) => entry.files);
    const names = [...new Set(moving.map((file) => file.name))];
    const target = folders.find((entry) => entry.folder === to);
    const registered = new Set(target?.files.map((file) => file.name.toLowerCase()));
    // Compared ignoring case: two such files cannot live side by side on every file system.
    const clashes = names.filter(
      (name) => registered.has(name.toLowerCase()) || this.files.findIgnoringCase(this.path(to, name)) !== null,
    );
    if (clashes.length > 0) throw new HttpError(409, `Already in ${to}: ${clashes.join(', ')}`);

    for (const name of names) {
      // A registered file that does not exist only changes its registration.
      if (this.files.effective(this.path(from, name)) !== null) this.files.move(this.path(from, name), this.path(to, name));
    }
    const destination = target ?? sources[0]!;
    for (const source of sources) source.files = [];
    destination.folder = to;
    destination.files = [...destination.files, ...moving];
    this.saveFolders(folders);
    return { folder: to, count: names.length };
  }

  /**
   * Names of all loot types the mission knows: db/types.xml plus every registered types file,
   * lowercased. A type that is commented out counts too: it was left out on purpose, for instance
   * because the game does not accept it, and must not be offered as missing again.
   */
  private ownTypes(): Set<string> {
    const sources = [
      this.path('db', 'types.xml'),
      ...parseCeFolders(this.readCore()).flatMap(({ folder, files }) =>
        files.filter((file) => file.type === 'types').map((file) => this.path(folder, file.name)),
      ),
    ];
    const names = sources.flatMap((source) => mentionedNames(this.files.effective(source) ?? '', 'type'));
    return new Set(names.map((name) => name.toLowerCase()));
  }

  /**
   * Loot types of the installed stock missions (all but our own) that the mission does not define,
   * each with its definition from the first stock mission that has it.
   */
  private vanillaTypes(): { references: string[]; missing: Map<string, { name: string; block: string }> } {
    const own = this.ownTypes();
    const references: string[] = [];
    const missing = new Map<string, { name: string; block: string }>();
    for (const mission of STOCK_MISSIONS.filter((candidate) => candidate !== this.content().mission)) {
      const types = this.files.installed(`mpmissions/${mission}/db/types.xml`);
      if (types === null) continue;
      references.push(mission);
      for (const [name, block] of namedBlocks(types, 'type')) {
        const key = name.toLowerCase();
        if (!own.has(key) && !missing.has(key)) missing.set(key, { name, block });
      }
    }
    return { references, missing };
  }

  /** Loot types of the installed game version that this mission does not define. */
  vanillaReport(): VanillaReport {
    const { references, missing } = this.vanillaTypes();
    return { references, missing: [...missing.values()].map((type) => type.name).sort() };
  }

  /** Adds the missing vanilla types, with their vanilla values, as a new economy file. */
  addMissingVanilla(): { file: string; count: number } {
    const { references, missing } = this.vanillaTypes();
    if (references.length === 0) throw new HttpError(409, 'No stock mission is installed to compare with');
    if (missing.size === 0) throw new HttpError(409, 'No vanilla types are missing');
    const name = `types_${new Date().toLocaleDateString('sv-SE')}.xml`;
    const blocks = [...missing.values()].map((type) => `\t${type.block}`);
    this.addFile(VANILLA_FOLDER, name, `<types>\n${blocks.join('\n')}\n</types>\n`);
    return { file: `${VANILLA_FOLDER}/${name}`, count: missing.size };
  }
}
