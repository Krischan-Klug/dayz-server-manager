import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { ArchiveDir, extract, originFields, receive, tar } from './archives.js';
import type { ConfigFiles } from './config/files.js';
import type { ModRef } from './config/schema.js';
import { readContent } from './config/store.js';
import { HttpError, messageOf } from './errors.js';
import type { RecordEvent } from './events.js';
import type { Downtime } from './server/controller.js';
import { mapOf } from './shared/missions.js';
import type {
  ApplyRequest,
  ConfigPackage,
  FileComparison,
  ModInfo,
  ModListChange,
  Origin,
  PackageManifest,
  PackagePreview,
  SettingChange,
} from './shared/types.js';
import { moveWorld } from './world.js';

/** Only the automatic `before-import` snapshots are pruned; packages a person made stay until deleted. */
const KEEP_AUTOMATIC = 30;
const MANIFEST = 'manifest.json';
const SETTINGS = 'content.yaml';
const FILES = 'files';
const MAX_UPLOAD_BYTES = 512 * 1024 ** 2;
const MAX_UNPACKED_BYTES = 2 * 1024 ** 3;

const manifestSchema = z.object({
  format: z.literal(1),
  createdAt: z.iso.datetime(),
  label: z.string(),
  automatic: z.boolean().default(false),
  managerVersion: z.string(),
  ...originFields,
}) satisfies z.ZodType<PackageManifest>;

/** `content.yaml` and below `files/` mission files and profiles/. */
function allows(entry: string, type: 'file' | 'directory'): boolean {
  if (entry === SETTINGS) return type === 'file';
  const parts = entry.split('/');
  const [top, area] = parts;
  if (top !== FILES) return false;
  if (area === undefined) return type === 'directory';
  // Files only inside profiles/ and inside a mission folder.
  if (area === 'profiles') return parts.length > 2 || type === 'directory';
  return area === 'mpmissions' && (parts.length > 3 || type === 'directory');
}

const readSettings = (dir: string) => readContent(path.join(dir, SETTINGS));

/** How a mod list changes from `current` to `next`. */
export function listChange(current: ModRef[], next: ModRef[]): ModListChange {
  const info = ({ id, name, title }: ModRef): ModInfo => ({ id, name, title: title ?? name });
  const ids = (mods: ModRef[]) => new Set(mods.map((mod) => mod.id));
  const [before, after] = [ids(current), ids(next)];
  const common = (mods: ModRef[], other: Set<string>) => mods.filter((mod) => other.has(mod.id)).map((mod) => mod.id);
  return {
    added: next.filter((mod) => !before.has(mod.id)).map(info),
    removed: current.filter((mod) => !after.has(mod.id)).map(info),
    reordered: !isDeepStrictEqual(common(current, after), common(next, before)),
  };
}

function settingChanges(current: Record<string, SettingChange['to']>, next: Record<string, SettingChange['to']>): SettingChange[] {
  return [...new Set([...Object.keys(current), ...Object.keys(next)])]
    .sort()
    .map((key) => ({ key, from: current[key] ?? null, to: next[key] ?? null }))
    .filter((change) => !isDeepStrictEqual(change.from, change.to));
}

export interface PackagesOptions {
  /** content.yaml and files/ of this instance */
  contentDir: string;
  serverDir: string;
  files: ConfigFiles;
  dir: string;
  stagingDir: string;
  origin: () => Origin;
  managerVersion: string;
  record: RecordEvent;
}

/**
 * Config packages: the whole configuration of an instance.
 *
 * ```
 * manifest.json   first entry; missing in packages of older versions
 * content.yaml
 * files/…         laid out like the server folder: the mission folder and profiles/, without runtime data
 * ```
 *
 * The same format serves as export, as import and as the local history. Bringing a package in is
 * always two steps: stage it to see what would change, then apply or discard it.
 */
export class Packages {
  private readonly archives: ArchiveDir<PackageManifest>;

  constructor(private readonly options: PackagesOptions) {
    this.archives = new ArchiveDir(options.dir, {
      manifest: MANIFEST,
      parse: (value) => manifestSchema.parse(value),
      allows,
      maxUnpackedBytes: MAX_UNPACKED_BYTES,
    });
  }

  list(): Promise<ConfigPackage[]> {
    return this.archives.list();
  }

  fileOf(name: string): string {
    return this.archives.fileOf(name);
  }

  remove(name: string): void {
    this.archives.remove(name);
  }

  /** Saves the current configuration as a package a person made; it stays until deleted. */
  create(label = ''): Promise<ConfigPackage> {
    return this.save(label, false);
  }

  private async save(label: string, automatic: boolean): Promise<ConfigPackage> {
    const work = this.archives.tempDir();
    try {
      const manifest: PackageManifest = {
        format: 1,
        createdAt: new Date().toISOString(),
        label,
        automatic,
        managerVersion: this.options.managerVersion,
        ...this.options.origin(),
      };
      fs.writeFileSync(path.join(work, MANIFEST), JSON.stringify(manifest, null, 2));
      const settings = path.join(this.options.contentDir, SETTINGS);
      if (fs.existsSync(settings)) fs.copyFileSync(settings, path.join(work, SETTINGS));
      this.options.files.snapshot(path.join(work, FILES));
      const entries = [MANIFEST, SETTINGS, FILES].filter((entry) => fs.existsSync(path.join(work, entry)));
      const created = await this.archives.create(label, (file) => tar('-czf', file, ['-C', work, ...entries]));
      await this.archives.prune(KEEP_AUTOMATIC, (archive) => archive.manifest?.automatic === true);
      return created;
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  /** Unpacks a package next to the content, after checking every entry, and reports what applying it would change. */
  async stage(archiveFile: string): Promise<PackagePreview> {
    this.discard();
    try {
      const { entries } = await this.archives.validate(archiveFile);
      if (!entries.includes(SETTINGS)) throw new Error(`${SETTINGS} is missing`);
      fs.mkdirSync(this.options.stagingDir, { recursive: true });
      await extract(archiveFile, this.options.stagingDir);
      readSettings(this.options.stagingDir);
    } catch (error) {
      this.discard();
      throw new HttpError(400, `Not a valid config package: ${messageOf(error)}`);
    }
    return this.preview()!;
  }

  async stageUpload(stream: Readable): Promise<PackagePreview> {
    const work = this.archives.tempDir();
    try {
      const upload = path.join(work, 'upload.tar.gz');
      await receive(stream, upload, MAX_UPLOAD_BYTES);
      return await this.stage(upload);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  /** What applying the staged package would change, or null when nothing is staged. */
  preview(): PackagePreview | null {
    const { stagingDir, contentDir, files, origin } = this.options;
    if (!fs.existsSync(path.join(stagingDir, SETTINGS))) return null;
    const manifestFile = path.join(stagingDir, MANIFEST);
    const [current, next] = [readSettings(contentDir), readSettings(stagingDir)];
    return {
      manifest: fs.existsSync(manifestFile) ? manifestSchema.parse(JSON.parse(fs.readFileSync(manifestFile, 'utf8'))) : null,
      installedBuild: origin().gameBuild,
      mission:
        current.mission === next.mission ? null : { from: current.mission, to: next.mission, sameMap: mapOf(current.mission) === mapOf(next.mission) },
      mods: listChange(current.mods, next.mods),
      serverMods: listChange(current.serverMods, next.serverMods),
      settings: settingChanges(current.settings, next.settings),
      ...files.diff(path.join(stagingDir, FILES), next.mission),
    };
  }

  /** Current and staged version of a changed text file. */
  compare(relative: string): FileComparison {
    if (!this.preview()) throw new HttpError(409, 'No package is staged');
    return this.options.files.compare(path.join(this.options.stagingDir, FILES), relative);
  }

  /**
   * Takes over the staged package as one operation: the game is stopped when it runs, the current
   * configuration is saved to the history, the package applied and the game started again. Mission
   * files and settings are taken as a whole, of profiles/ only the chosen files. Throws at once
   * when the selection does not fit the package.
   */
  apply({ profiles, keepWorld }: ApplyRequest, server: Downtime): Promise<void> {
    const preview = this.preview();
    if (!preview) throw new HttpError(409, 'No package is staged');
    const offered = new Set([...preview.profiles.added, ...preview.profiles.changed]);
    const unknown = profiles.find((file) => !offered.has(file));
    if (unknown) throw new HttpError(400, `${unknown}: not a profiles/ file of this package`);

    return server.whileStopped('Applying config package', async () => {
      const { stagingDir, contentDir, serverDir, files } = this.options;
      await this.save('before-import', true);
      files.restore(path.join(stagingDir, FILES), readSettings(stagingDir).mission, profiles);
      fs.mkdirSync(contentDir, { recursive: true });
      fs.copyFileSync(path.join(stagingDir, SETTINGS), path.join(contentDir, SETTINGS));
      const moved = keepWorld && preview.mission?.sameMap === true && moveWorld(serverDir, preview.mission.from, preview.mission.to);
      this.discard();

      const { manifest } = preview;
      const label = manifest?.label ? ` "${manifest.label}"` : '';
      const origin = manifest ? `from ${manifest.instance}` : 'of unknown origin';
      this.options.record('imported', `Config package${label} ${origin} imported${moved ? `, world moved to ${preview.mission!.to}` : ''}`);
    });
  }

  discard(): void {
    fs.rmSync(this.options.stagingDir, { recursive: true, force: true });
  }
}
