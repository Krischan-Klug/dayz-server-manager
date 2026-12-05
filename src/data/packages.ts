import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { ConfigFiles } from '../config/files.js';
import { readContent, writeContent, type ConfigStore } from '../config/store.js';
import { HttpError } from '../errors.js';
import type { RecordEvent } from '../events.js';
import type { Downtime } from '../server/downtime.js';
import { isNativeCode, MISSIONS, PROFILES } from '../server/layout.js';
import { messageOf } from '../shared/format.js';
import { mapOf } from '../shared/missions.js';
import { listChange } from '../shared/mods.js';
import type {
  ConfigPackage,
  FileComparison,
  ImportRequest,
  Origin,
  PackageManifest,
  PackagePreview,
  SettingChange,
} from '../shared/types.js';
import { ArchiveDir, originFields, receive } from './archives.js';
import { extract, tar } from './tar.js';
import { moveWorld } from './world.js';

/** Only the automatic `before-import` packages are pruned; packages a person made stay until deleted. */
const KEEP_AUTOMATIC = 30;
const MANIFEST = 'manifest.json';
const CONTENT_FILE = 'content.yaml';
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
  if (entry === CONTENT_FILE) return type === 'file';
  const parts = entry.split('/');
  const [top, area] = parts;
  if (top !== FILES || (type === 'file' && isNativeCode(entry))) return false;
  if (area === undefined) return type === 'directory';
  // Files only inside profiles/ and inside a mission folder.
  if (area === PROFILES) return parts.length > 2 || type === 'directory';
  return area === MISSIONS && (parts.length > 3 || type === 'directory');
}

/** The content a package carries, once it is unpacked into `dir`. */
const readPackedContent = (dir: string) => readContent(path.join(dir, CONTENT_FILE));

function settingChanges(current: Record<string, SettingChange['to']>, next: Record<string, SettingChange['to']>): SettingChange[] {
  return [...new Set([...Object.keys(current), ...Object.keys(next)])]
    .sort()
    .map((key) => ({ key, from: current[key] ?? null, to: next[key] ?? null }))
    .filter((change) => !isDeepStrictEqual(change.from, change.to));
}

interface PackagesOptions {
  /** Owns the live content.yaml: asked for the current content, handed the imported one */
  store: Pick<ConfigStore, 'load' | 'saveContent'>;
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
 * The same format serves as export, as import and as the package list. Bringing a package in is
 * always two steps: stage it to see what would change, then import or discard it.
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
      writeContent(path.join(work, CONTENT_FILE), this.options.store.load().content);
      this.options.files.copyInto(path.join(work, FILES));
      const entries = [MANIFEST, CONTENT_FILE, FILES].filter((entry) => fs.existsSync(path.join(work, entry)));
      const created = await this.addArchive(label, (file) => tar('-czf', file, ['-C', work, ...entries]));
      await this.pruneArchives(KEEP_AUTOMATIC, (archive) => archive.manifest?.automatic === true);
      return created;
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  /** Deletes a package of the list; refused while one is being staged or imported, which may be this one. */
  override remove(name: string): void {
    this.ensureIdle();
    super.remove(name);
  }

  /** Unpacks a package next to the content, after checking every entry, and reports what importing it would change. */
  async stage(archiveFile: string): Promise<PackagePreview> {
    this.ensureIdle();
    this.busy = 'staging';
    try {
      this.clear();
      try {
        const { manifest, entries } = await this.validate(archiveFile);
        if (!manifest) throw new Error(`${MANIFEST} is missing`);
        if (!entries.includes(CONTENT_FILE)) throw new Error(`${CONTENT_FILE} is missing`);
        fs.mkdirSync(this.options.stagingDir, { recursive: true });
        await extract(archiveFile, this.options.stagingDir);
        // Refused here unless it reads like the live file, which is held to what a save accepts.
        readPackedContent(this.options.stagingDir);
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

  /**
   * What importing the staged package would change, or null when nothing is staged. The content
   * is compared with what the manager runs with: the last valid version while the live
   * content.yaml is invalid, which an import repairs.
   */
  preview(): PackagePreview | null {
    const { stagingDir, store, files, origin } = this.options;
    if (!this.staged()) return null;
    const [current, next] = [store.load().content, readPackedContent(stagingDir)];
    return {
      manifest: manifestSchema.parse(JSON.parse(fs.readFileSync(path.join(stagingDir, MANIFEST), 'utf8'))),
      installedBuild: origin().gameBuild,
      mission:
        current.mission === next.mission ? null : { from: current.mission, to: next.mission, sameMap: mapOf(current.mission) === mapOf(next.mission) },
      mods: listChange(current.mods, next.mods),
      serverMods: listChange(current.serverMods, next.serverMods),
      settings: settingChanges(current.settings, next.settings),
      files: files.diff(path.join(stagingDir, FILES), next.mission),
      gameFiles: files.gameFiles(next.mission),
    };
  }

  /** Current and staged version of a changed text file. */
  compare(relative: string): FileComparison {
    if (!this.staged()) throw new HttpError(409, 'No package is staged');
    return this.options.files.compare(path.join(this.options.stagingDir, FILES), relative);
  }

  /**
   * Checks an import before anything happens: a package is staged, at rest, and every chosen file
   * is one of its changes. Answers with what importing all of it changes.
   */
  check({ files }: ImportRequest): PackagePreview {
    this.ensureIdle();
    const preview = this.preview();
    if (!preview) throw new HttpError(409, 'No package is staged');
    const offered = new Set(preview.files.map((change) => change.path));
    const unknown = files.find((file) => !offered.has(file));
    if (unknown) throw new HttpError(400, `${unknown}: not a change of this package`);
    return preview;
  }

  /**
   * Takes over the staged package as one operation: the game is stopped when it runs, the current
   * configuration is saved to the package list, the package taken over and the game started again.
   * The content is taken as a whole, of the files in the mission folder and in profiles/ the chosen
   * changes. The content replaces the live one whatever anyone has open. Until it is done, the
   * staged package cannot be replaced or discarded, so what is imported is what this preview showed.
   */
  async import(selection: ImportRequest, server: Downtime): Promise<void> {
    const preview = this.check(selection);
    this.busy = 'importing';
    try {
      await server.whileStopped('Importing config package', async (changing) => {
        const { stagingDir, store, serverDir, files } = this.options;
        let moved = false;
        try {
          await this.save('before-import', true);
          const content = readPackedContent(stagingDir);
          changing();
          files.restore(path.join(stagingDir, FILES), content.mission, selection.files);
          store.saveContent(content);
          moved = selection.keepWorld && preview.mission?.sameMap === true && moveWorld(serverDir, preview.mission.from, preview.mission.to);
        } catch (error) {
          this.options.record('operation-failed', `Config package import failed: ${messageOf(error)}`);
          throw error;
        }
        this.clear();

        const { manifest } = preview;
        const label = manifest.label ? ` "${manifest.label}"` : '';
        this.options.record('imported', `Config package${label} from ${manifest.instance} imported${moved ? `, world moved to ${preview.mission!.to}` : ''}`);
      });
    } finally {
      this.busy = null;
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
    return fs.existsSync(path.join(this.options.stagingDir, CONTENT_FILE));
  }

  private clear(): void {
    fs.rmSync(this.options.stagingDir, { recursive: true, force: true });
  }
}
