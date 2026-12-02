import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { z } from 'zod';
import { ArchiveDir, extract, originFields, receive, tar } from './archives.js';
import { HttpError, messageOf } from './errors.js';
import type { RecordEvent } from './events.js';
import { RUNTIME_EXTENSIONS } from './logfiles.js';
import type { Downtime } from './server/controller.js';
import { mapOf } from './shared/missions.js';
import {
  BACKUP_PARTS,
  BACKUP_REASONS,
  type Backup,
  type BackupManifest,
  type BackupPart,
  type BackupReason,
  type Origin,
  type WipeScope,
} from './shared/types.js';
import { missionDir, STORAGE_DIR, storageDirs, wipeWorld } from './world.js';

const MANIFEST = 'backup.json';
/** Access lists in the server folder, as far as they exist */
const ACCESS_FILES = ['ban.txt', 'whitelist.txt', 'priority.txt', 'battleye/bans.txt'];
/** Only these count against `backup.keep`; manual and uploaded backups stay until deleted. */
const AUTOMATIC: BackupReason[] = ['restart', 'before-restore', 'before-wipe'];
const WIPED: Record<WipeScope, string> = { all: 'world and players', world: 'world, players kept', players: 'players, world kept' };
const MAX_UPLOAD_BYTES = 8 * 1024 ** 3;
const MAX_UNPACKED_BYTES = 32 * 1024 ** 3;

const manifestSchema = z.object({
  format: z.literal(1),
  createdAt: z.iso.datetime(),
  reason: z.enum(BACKUP_REASONS),
  cleanStop: z.boolean().default(true),
  ...originFields,
  parts: z.array(z.enum(BACKUP_PARTS)).min(1),
}) satisfies z.ZodType<BackupManifest>;

/** The archive layout below the manifest: `world/storage_<n>/…`, `profiles/…`, `access/<list>`. */
function allows(entry: string, type: 'file' | 'directory'): boolean {
  const [part, ...rest] = entry.split('/');
  if (rest.length === 0) return type === 'directory' && (BACKUP_PARTS as readonly string[]).includes(part!);
  if (part === 'world') return STORAGE_DIR.test(rest[0]!) && (rest.length > 1 || type === 'directory');
  if (part === 'profiles') return true;
  if (part === 'access') return type === 'file' ? ACCESS_FILES.includes(rest.join('/')) : rest.join('/') === 'battleye';
  return false;
}

export interface BackupsOptions {
  dir: string;
  serverDir: string;
  /** The instance and what it runs now */
  origin: () => Origin;
  /** Automatic backups to keep */
  keep: () => number;
  record: RecordEvent;
}

/**
 * World backups: one `.tar.gz` per backup, independent of the mission folder's name.
 *
 * ```
 * backup.json          manifest, first entry
 * world/storage_<n>/…  the current mission's storage_* folders
 * profiles/…           mod data and config, without logs and dumps
 * access/…             ban.txt, whitelist.txt, priority.txt, battleye/bans.txt
 * ```
 */
export class Backups {
  private readonly archives: ArchiveDir<BackupManifest>;

  constructor(private readonly options: BackupsOptions) {
    this.archives = new ArchiveDir(options.dir, {
      manifest: MANIFEST,
      parse: (value) => manifestSchema.parse(value),
      allows,
      maxUnpackedBytes: MAX_UNPACKED_BYTES,
    });
  }

  list(): Promise<Backup[]> {
    return this.archives.list();
  }

  fileOf(name: string): string {
    return this.archives.fileOf(name);
  }

  remove(name: string): void {
    this.archives.remove(name);
  }

  /**
   * Takes a backup and records it. The game must be stopped; `cleanStop` says whether it last
   * ended cleanly. After an unclean end the backup is still taken: it may be the only copy.
   */
  async create(reason: BackupReason, cleanStop: boolean): Promise<Backup> {
    const backup = await this.take(reason, cleanStop);
    await this.prune();
    if (!backup) throw new HttpError(409, 'Nothing to back up yet');
    this.options.record('backup', `Backup created: ${backup.name}${cleanStop ? '' : ' (after an unclean stop)'}`, { backup: backup.name });
    return backup;
  }

  /**
   * A manual backup as one operation, like a restore: the game is stopped when it runs, the
   * backup is taken, and the game starts again when it ran. A backup changes nothing on the
   * server, so the game starts again also when it fails.
   */
  backUp(server: Downtime): Promise<void> {
    return server.whileStopped(
      'Creating backup',
      async () => {
        await this.create('manual', server.cleanEnd);
      },
      { startOnFailure: true },
    );
  }

  /** Takes over an uploaded backup after checking every entry. It is listed as `upload`. */
  async upload(stream: Readable): Promise<Backup> {
    const work = this.archives.tempDir();
    try {
      const received = path.join(work, 'upload.tar.gz');
      await receive(stream, received, MAX_UPLOAD_BYTES);
      const manifest = await this.inspect(received);
      const unpacked = path.join(work, 'unpacked');
      fs.mkdirSync(unpacked);
      await extract(received, unpacked);
      fs.writeFileSync(path.join(unpacked, MANIFEST), JSON.stringify({ ...manifest, reason: 'upload' } satisfies BackupManifest, null, 2));
      return await this.archives.create('upload', (file) => tar('-czf', file, ['-C', unpacked, MANIFEST, ...manifest.parts]));
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  /** Checks a restore before anything happens: the backup is valid, contains the parts and, for the world, is of the current map. */
  async check(name: string, parts: BackupPart[]): Promise<BackupManifest> {
    const backup = (await this.list()).find((candidate) => candidate.name === name);
    if (!backup) throw new HttpError(404, 'Backup not found');
    const { manifest } = backup;
    if (!manifest) throw new HttpError(400, 'This backup is invalid and can only be deleted');
    if (parts.length === 0) throw new HttpError(400, 'Nothing chosen to restore');
    const missing = parts.filter((part) => !manifest.parts.includes(part));
    if (missing.length > 0) throw new HttpError(400, `The backup does not contain: ${missing.join(', ')}`);
    const { mission } = this.options.origin();
    if (parts.includes('world') && mapOf(manifest.mission) !== mapOf(mission)) {
      throw new HttpError(409, `The world is from the map ${mapOf(manifest.mission)}, the current mission ${mission} is on ${mapOf(mission)}`);
    }
    return manifest;
  }

  /**
   * Restores parts of a backup as one operation: the game is stopped when it runs, the current
   * state is saved as a `before-restore` backup, the parts are restored, and the game starts again
   * when it ran and the restore succeeded. After a failure the safety backup holds the previous state.
   */
  restore(name: string, parts: BackupPart[], server: Downtime): Promise<void> {
    return server.whileStopped('Restoring backup', async () => {
      await this.check(name, parts);
      const safety = await this.take('before-restore', server.cleanEnd);
      const saved = safety ? ` The previous state is saved as ${safety.name}.` : '';
      try {
        await this.unpack(this.archives.fileOf(name), parts);
      } catch (error) {
        throw new Error(`Restore failed: ${messageOf(error)}.${saved}`);
      } finally {
        await this.prune();
      }
      this.options.record('restored', `Backup restored: ${name} (${parts.join(', ')}).${saved}`, { backup: name, parts });
    });
  }

  /**
   * Wipes the world state of the current mission as one operation, like a restore: the game is
   * stopped when it runs, the current state is saved as a `before-wipe` backup first, and the game
   * starts again when it ran. Without that backup nothing is deleted.
   */
  wipe(scope: WipeScope, server: Downtime): Promise<void> {
    return server.whileStopped('Wiping', async () => {
      const safety = await this.take('before-wipe', server.cleanEnd);
      await this.prune();
      const saved = safety ? ` The previous state is saved as ${safety.name}.` : '';
      wipeWorld(this.options.serverDir, this.options.origin().mission, scope);
      this.options.record('wiped', `Wiped: ${WIPED[scope]}.${saved}`, { scope });
    });
  }

  /** Null when there is nothing to back up. */
  private async take(reason: BackupReason, cleanStop: boolean): Promise<Backup | null> {
    const { serverDir } = this.options;
    const origin = this.options.origin();
    const sources: Record<BackupPart, string[]> = {
      world: storageDirs(serverDir, origin.mission).map((folder) => `mpmissions/${origin.mission}/${folder}`),
      profiles: fs.existsSync(path.join(serverDir, 'profiles')) ? ['profiles'] : [],
      access: ACCESS_FILES.filter((file) => fs.existsSync(path.join(serverDir, file))),
    };
    const parts = BACKUP_PARTS.filter((part) => sources[part].length > 0);
    if (parts.length === 0) return null;

    const manifest: BackupManifest = { format: 1, createdAt: new Date().toISOString(), reason, cleanStop, ...origin, parts };
    const work = this.archives.tempDir();
    try {
      fs.writeFileSync(path.join(work, MANIFEST), JSON.stringify(manifest, null, 2));
      return await this.archives.create(reason, (file) =>
        tar('-czf', file, [
          '--ignore-case',
          ...RUNTIME_EXTENSIONS.map((extension) => `--exclude=profiles/*.${extension}`),
          // Paths in the server folder become the archive layout.
          '--transform=s,^mpmissions/[^/]*/,world/,',
          ...sources.access.map((access) => `--transform=s,^${access.replaceAll('.', '\\.')}$,access/${access},`),
          '-C', work, MANIFEST,
          '-C', serverDir, ...sources.world, ...sources.profiles, ...sources.access,
        ]),
      );
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  /** Unclean automatic backups never count toward `keep`, so they cannot push out a clean one. */
  private prune(): Promise<void> {
    return this.archives.prune(
      this.options.keep(),
      (backup) => backup.manifest !== null && AUTOMATIC.includes(backup.manifest.reason),
      (backup) => backup.manifest!.cleanStop,
    );
  }

  /** Validates an archive as a backup; throws 400 with the reason. */
  private async inspect(file: string): Promise<BackupManifest> {
    try {
      const { manifest, entries } = await this.archives.validate(file);
      if (!manifest) throw new Error(`${MANIFEST} is missing`);
      const present = new Set(entries.map((entry) => entry.split('/')[0]));
      if (present.size !== manifest.parts.length || !manifest.parts.every((part) => present.has(part))) {
        throw new Error(`the parts in ${MANIFEST} do not match the content`);
      }
      return manifest;
    } catch (error) {
      throw new HttpError(400, `Not a valid backup: ${messageOf(error)}`);
    }
  }

  /** Puts the parts of a backup in place. The game must be stopped. */
  private async unpack(file: string, parts: BackupPart[]): Promise<void> {
    await this.inspect(file);
    const { serverDir } = this.options;
    const work = this.archives.tempDir();
    try {
      await extract(file, work, parts);
      const move = (from: string, to: string) => {
        fs.rmSync(to, { recursive: true, force: true });
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.renameSync(from, to);
      };

      if (parts.includes('world')) {
        const { mission } = this.options.origin();
        for (const folder of storageDirs(serverDir, mission)) fs.rmSync(path.join(missionDir(serverDir, mission), folder), { recursive: true });
        for (const folder of fs.readdirSync(path.join(work, 'world'))) move(path.join(work, 'world', folder), path.join(missionDir(serverDir, mission), folder));
      }
      // Each top-level entry of profiles/ is replaced as a whole; others stay.
      if (parts.includes('profiles')) {
        for (const entry of fs.readdirSync(path.join(work, 'profiles'))) move(path.join(work, 'profiles', entry), path.join(serverDir, 'profiles', entry));
      }
      if (parts.includes('access')) {
        for (const access of ACCESS_FILES) {
          const source = path.join(work, 'access', access);
          if (fs.existsSync(source)) move(source, path.join(serverDir, access));
        }
      }
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }
}
