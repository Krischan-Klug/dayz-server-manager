import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { ArchiveDir, extract, originFields, receive, tar } from './archives.js';
import { writeAtomic } from './atomic.js';
import { isNativeCode, type ConfigFiles } from './config/files.js';
import { contentSchema, type ModRef } from './config/schema.js';
import { problemOf, readContent } from './config/store.js';
import { HttpError } from './errors.js';
import type { RecordEvent } from './events.js';
import type { Downtime } from './server/controller.js';
import { messageOf } from './shared/format.js';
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

/** Only the automatic `before-import` packages are pruned; packages a person made stay until deleted. */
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
  automatic: z.boolean(),
  managerVersion: z.string(),
  ...originFields,
}) satisfies z.ZodType<PackageManifest>;

/** `content.yaml` and below `files/` mission files and profiles/. */
function allows(entry: string, type: 'file' | 'directory'): boolean {
  if (entry === SETTINGS) return type === 'file';
  const parts = entry.split('/');
  const [top, area] = parts;
  if (top !== FILES || (type === 'file' && isNativeCode(entry))) return false;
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

interface PackagesOptions {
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
 * manifest.json   first entry
 * content.yaml
 * files/…         laid out like the server folder: the mission folder and profiles/, without runtime data
 * ```
 *
 * The same format serves as export, as import and as the local history. Bringing a package in is
 * always two steps: stage it to see what would change, then apply or discard it.
 */
export class Packages extends ArchiveDir<PackageManifest> {
  /** Staging or importing in progress: the staged package must not change meanwhile */
  private busy: 'staging' | 'importing' | null = null;

  constructor(private readonly options: PackagesOptions) {
    super(options.dir, { manifest: MANIFEST, parse: (value) => manifestSchema.parse(value), allows, maxUnpackedBytes: MAX_UNPACKED_BYTES });
  }

  /** Saves the current configuration as a package a person made; it stays until deleted. */
  create(label = ''): Promise<ConfigPackage> {
    return this.save(label, false);
  }

  private async save(label: string, automatic: boolean): Promise<ConfigPackage> {
    const work = this.workDir();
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
      this.options.files.copyInto(path.join(work, FILES));
      const entries = [MANIFEST, SETTINGS, FILES].filter((entry) => fs.existsSync(path.join(work, entry)));
      const created = await this.addArchive(label, (file) => tar('-czf', file, ['-C', work, ...entries]));
      await this.pruneArchives(KEEP_AUTOMATIC, (archive) => archive.manifest?.automatic === true);
      return created;
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  /** Unpacks a package next to the content, after checking every entry, and reports what applying it would change. */
  async stage(archiveFile: string): Promise<PackagePreview> {
    this.ensureIdle();
    this.busy = 'staging';
    try {
      this.clear();
      try {
        const { manifest, entries } = await this.validate(archiveFile);
        if (!manifest) throw new Error(`${MANIFEST} is missing`);
        if (!entries.includes(SETTINGS)) throw new Error(`${SETTINGS} is missing`);
        fs.mkdirSync(this.options.stagingDir, { recursive: true });
        await extract(archiveFile, this.options.stagingDir);
        // Read tolerantly like the live file, then held to what a save accepts.
        const settings = contentSchema.safeParse(readSettings(this.options.stagingDir));
        if (!settings.success) throw new Error(problemOf(SETTINGS, settings.error));
      } catch (error) {
        this.clear();
        throw new HttpError(400, `Not a valid config package: ${messageOf(error)}`);
      }
      return this.preview()!;
    } finally {
      this.busy = null;
    }
  }

  async stageUpload(stream: Readable): Promise<PackagePreview> {
    // Before a large upload is received, not only after.
    this.ensureIdle();
    const work = this.workDir();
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
    if (!this.staged()) return null;
    const [current, next] = [readSettings(contentDir), readSettings(stagingDir)];
    return {
      manifest: manifestSchema.parse(JSON.parse(fs.readFileSync(path.join(stagingDir, MANIFEST), 'utf8'))),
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
    if (!this.staged()) throw new HttpError(409, 'No package is staged');
    return this.options.files.compare(path.join(this.options.stagingDir, FILES), relative);
  }

  /**
   * Takes over the staged package as one operation: the game is stopped when it runs, the current
   * configuration is saved to the history, the package applied and the game started again. Mission
   * files and settings are taken as a whole, of profiles/ only the chosen files. Throws at once
   * when the selection does not fit the package. Until it is done, the staged package cannot be
   * replaced or discarded, so what is applied is what this preview showed.
   */
  apply({ profiles, keepWorld }: ApplyRequest, server: Downtime): Promise<void> {
    this.ensureIdle();
    this.busy = 'importing';
    let started = false;
    try {
      const preview = this.preview();
      if (!preview) throw new HttpError(409, 'No package is staged');
      const offered = new Set([...preview.profiles.added, ...preview.profiles.changed]);
      const unknown = profiles.find((file) => !offered.has(file));
      if (unknown) throw new HttpError(400, `${unknown}: not a profiles/ file of this package`);

      started = true;
      return server
        .whileStopped('Applying config package', async (changing) => {
          const { stagingDir, contentDir, serverDir, files } = this.options;
          try {
            await this.save('before-import', true);
            changing();
            files.restore(path.join(stagingDir, FILES), readSettings(stagingDir).mission, profiles);
            writeAtomic(path.join(contentDir, SETTINGS), fs.readFileSync(path.join(stagingDir, SETTINGS), 'utf8'));
          } catch (error) {
            this.options.record('operation-failed', `Config package import failed: ${messageOf(error)}`);
            throw error;
          }
          const moved = keepWorld && preview.mission?.sameMap === true && moveWorld(serverDir, preview.mission.from, preview.mission.to);
          this.clear();

          const { manifest } = preview;
          const label = manifest.label ? ` "${manifest.label}"` : '';
          this.options.record('imported', `Config package${label} from ${manifest.instance} imported${moved ? `, world moved to ${preview.mission!.to}` : ''}`);
        })
        .finally(() => (this.busy = null));
    } finally {
      if (!started) this.busy = null;
    }
  }

  /** Drops the staged package. */
  discard(): void {
    this.ensureIdle();
    this.clear();
  }

  /** Refuses while a package is being staged or imported. */
  private ensureIdle(): void {
    if (this.busy === 'importing') throw new HttpError(409, 'The staged config package is being imported; try again once that is done');
    if (this.busy === 'staging') throw new HttpError(409, 'A config package is being staged; try again in a moment');
  }

  private staged(): boolean {
    return fs.existsSync(path.join(this.options.stagingDir, SETTINGS));
  }

  private clear(): void {
    fs.rmSync(this.options.stagingDir, { recursive: true, force: true });
  }
}
