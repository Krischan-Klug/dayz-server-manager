import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import type { RecordEvent } from '../events.js';
import type { Downtime, StoppedWork } from '../server/downtime.js';
import { ACCESS_FILES, BATTLEYE, isNativeCode, isRuntimeFile, isWorldFolder, missionDir, missionPath, MISSIONS, PROFILES, profilesDir, worldFolders } from '../server/layout.js';
import { messageOf } from '../shared/format.js';
import { mapOf } from '../shared/missions.js';
import {
  BACKUP_PARTS,
  BACKUP_REASONS,
  type Backup,
  type BackupManifest,
  type BackupPart,
  type BackupReason,
  type Origin,
  type WipeScope,
} from '../shared/types.js';
import { ArchiveDir, originFields, receive } from './archives.js';
import { extract, tar } from './tar.js';
import { wipeWorld } from './world.js';

const MANIFEST = 'backup.json';
/** The access lists in the server folder, as far as they exist */
const ACCESS: string[] = Object.values(ACCESS_FILES);
/** Only these count against `backup.keep`; manual and uploaded backups stay until deleted. */
const AUTOMATIC: BackupReason[] = ['restart', 'before-restore', 'before-wipe'];
/** What the status says while a backup is taken, by hand or for a planned restart */
const CREATING = 'Creating backup';
const WIPED: Record<WipeScope, string> = { all: 'world and players', world: 'world, players kept', players: 'players, world kept' };
const MAX_UPLOAD_BYTES = 8 * 1024 ** 3;
const MAX_UNPACKED_BYTES = 32 * 1024 ** 3;

const manifestSchema = z.object({
  format: z.literal(1),
  createdAt: z.iso.datetime(),
  reason: z.enum(BACKUP_REASONS),
  cleanStop: z.boolean(),
  ...originFields,
  parts: z.array(z.enum(BACKUP_PARTS)).min(1),
}) satisfies z.ZodType<BackupManifest>;

/**
 * The archive layout below the manifest: `world/storage_<n>/…`, `profiles/…`, `access/<list>`.
 * `take` leaves out what this refuses, by the same predicates.
 */
function allows(entry: string, type: 'file' | 'directory'): boolean {
  const [part, ...rest] = entry.split('/');
  if (rest.length === 0) return type === 'directory' && (BACKUP_PARTS as readonly string[]).includes(part!);
  if (part === 'world') return isWorldFolder(rest[0]!) && (rest.length > 1 || type === 'directory');
  if (part === 'profiles') return type === 'directory' || !isNativeCode(entry);
  if (part === 'access') return type === 'file' ? ACCESS.includes(rest.join('/')) : rest.join('/') === BATTLEYE;
  return false;
}

interface BackupsOptions {
  dir: string;
  serverDir: string;
  /** The instance and what it runs now */
  origin: () => Origin;
  /** Automatic backups to keep */
  keep: () => number;
  record: RecordEvent;
  log: (text: string) => void;
}

/**
 * World backups: one `.tar.gz` per backup, independent of the mission folder's name.
 *
 * ```
 * backup.json          manifest, first entry
 * world/storage_<n>/…  the current mission's world folders
 * profiles/…           mod data and config, without logs, dumps and native code
 * access/…             ban.txt, whitelist.txt, priority.txt, battleye/bans.txt
 * ```
 */
export class Backups extends ArchiveDir<BackupManifest> {
  constructor(private readonly options: BackupsOptions) {
    super(options.dir, { manifest: MANIFEST, parse: (value) => manifestSchema.parse(value), allows, maxUnpackedBytes: MAX_UNPACKED_BYTES });
  }

  /**
   * A manual backup as one operation, like a restore: the game is stopped when it runs, the
   * backup is taken, and the game starts again when it ran. A backup changes nothing on the
   * server, so the game starts again also when it fails.
   */
  backUp(server: Downtime): Promise<void> {
    return server.whileStopped(CREATING, async () => {
      if (!(await this.create('manual', server.cleanStop, 'Backup failed'))) throw new HttpError(409, 'Nothing to back up yet');
    });
  }

  /**
   * The backup of a planned restart, as work for the downtime of that restart. It never fails: a
   * backup that cannot be taken is recorded and must not keep the server down.
   */
  duringRestart(server: Pick<Downtime, 'cleanStop'>): StoppedWork {
    return {
      operation: CREATING,
      task: async () => {
        const backup = await this.create('restart', server.cleanStop, 'Backup before the restart failed').catch(() => undefined);
        if (backup === null) this.options.log('Backup skipped: nothing to back up yet');
      },
    };
  }

  /** Takes over an uploaded backup after checking every entry. It is listed as `upload`. */
  async upload(stream: Readable): Promise<Backup> {
    const work = this.workDir();
    try {
      const received = path.join(work, 'upload.tar.gz');
      await receive(stream, received, MAX_UPLOAD_BYTES);
      const manifest = await this.inspect(received);
      const unpacked = path.join(work, 'unpacked');
      fs.mkdirSync(unpacked);
      await extract(received, unpacked);
      fs.writeFileSync(path.join(unpacked, MANIFEST), JSON.stringify({ ...manifest, reason: 'upload' } satisfies BackupManifest, null, 2));
      return await this.addArchive('upload', (file) => tar('-czf', file, ['-C', unpacked, MANIFEST, ...manifest.parts]));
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
   * when it ran. A failure before anything changed starts it again too; one while restoring leaves
   * it stopped, with the previous state put back and kept in the safety backup.
   */
  restore(name: string, parts: BackupPart[], server: Downtime): Promise<void> {
    return server.whileStopped('Restoring backup', (changing) =>
      this.failureRecorded('Restore', async () => {
        await this.check(name, parts);
        const safety = await this.take('before-restore', server.cleanStop);
        const saved = safety ? ` The previous state is saved as ${safety.name}.` : '';
        try {
          await this.unpack(this.fileOf(name), parts, changing);
        } catch (error) {
          throw new Error(`Restore failed: ${messageOf(error)}.${saved}`);
        } finally {
          await this.prune();
        }
        this.options.record('restored', `Backup restored: ${name} (${parts.join(', ')}).${saved}`, { backup: name, parts });
      }),
    );
  }

  /**
   * Wipes the world state of the current mission as one operation, like a restore: the game is
   * stopped when it runs, the current state is saved as a `before-wipe` backup first, and the game
   * starts again when it ran. Without that backup nothing is deleted.
   */
  wipe(scope: WipeScope, server: Downtime): Promise<void> {
    return server.whileStopped('Wiping', (changing) =>
      this.failureRecorded('Wipe', async () => {
        const safety = await this.take('before-wipe', server.cleanStop);
        await this.prune();
        const saved = safety ? ` The previous state is saved as ${safety.name}.` : '';
        changing();
        wipeWorld(this.options.serverDir, this.options.origin().mission, scope);
        this.options.record('wiped', `Wiped: ${WIPED[scope]}.${saved}`, { scope });
      }),
    );
  }

  /** Runs a restore or wipe and records its failure as `operation-failed`; the error stays the outcome. */
  private async failureRecorded(what: string, operation: () => Promise<void>): Promise<void> {
    try {
      await operation();
    } catch (error) {
      const reason = messageOf(error);
      this.options.record('operation-failed', reason.startsWith(`${what} failed`) ? reason : `${what} failed: ${reason}`);
      throw error;
    }
  }

  /**
   * Takes a backup and records it; null when there is nothing to back up yet. The game must be
   * stopped; `cleanStop` says whether it last ended cleanly. After an unclean end the backup is
   * still taken: it may be the only copy. A failure is recorded as `backup-failed`, beginning
   * with `failed`, and stays the outcome.
   */
  private async create(reason: 'manual' | 'restart', cleanStop: boolean, failed: string): Promise<Backup | null> {
    try {
      const backup = await this.take(reason, cleanStop);
      await this.prune();
      if (backup) this.options.record('backup', `Backup created: ${backup.name}${cleanStop ? '' : ' (after an unclean stop)'}`, { backup: backup.name });
      return backup;
    } catch (error) {
      this.options.record('backup-failed', `${failed}: ${messageOf(error)}`);
      throw error;
    }
  }

  /** Null when there is nothing to back up. */
  private async take(reason: BackupReason, cleanStop: boolean): Promise<Backup | null> {
    const { serverDir } = this.options;
    const origin = this.options.origin();
    const sources: Record<BackupPart, string[]> = {
      world: worldFolders(serverDir, origin.mission).map((folder) => missionPath(origin.mission, folder)),
      profiles: fs.existsSync(profilesDir(serverDir)) ? [PROFILES] : [],
      access: ACCESS.filter((file) => fs.existsSync(path.join(serverDir, file))),
    };
    const parts = BACKUP_PARTS.filter((part) => sources[part].length > 0);
    if (parts.length === 0) return null;

    const manifest: BackupManifest = { format: 1, createdAt: new Date().toISOString(), reason, cleanStop, ...origin, parts };
    const work = this.workDir();
    try {
      fs.writeFileSync(path.join(work, MANIFEST), JSON.stringify(manifest, null, 2));
      return await this.addArchive(reason, (file) =>
        tar('-czf', file, [
          // Each entry that stays out is excluded literally, from the top. No links in a backup: a
          // restore refuses them, since one planted by the game could point anywhere; a file with
          // several hard links goes in as a copy each time.
          '--hard-dereference',
          '--no-wildcards',
          '--anchored',
          ...[...sources.world, ...sources.profiles].flatMap((dir) => leftOut(serverDir, dir)).map((entry) => `--exclude=${entry}`),
          // Paths in the server folder become the archive layout.
          `--transform=s,^${MISSIONS}/[^/]*/,world/,`,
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
    return this.pruneArchives(
      this.options.keep(),
      (backup) => backup.manifest !== null && AUTOMATIC.includes(backup.manifest.reason),
      (backup) => backup.manifest!.cleanStop,
    );
  }

  /** Validates an archive as a backup; throws 400 with the reason. */
  private async inspect(file: string): Promise<BackupManifest> {
    try {
      const { manifest, entries } = await this.validate(file);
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

  /**
   * Puts the parts of a backup in place, calling `changing` right before the first change. The
   * game must be stopped. What it replaces is moved aside first and deleted only once everything
   * is in place; after a failure it is put back.
   */
  private async unpack(file: string, parts: BackupPart[], changing: () => void): Promise<void> {
    await this.inspect(file);
    const { serverDir } = this.options;
    const work = this.workDir();
    const aside = path.join(work, 'aside');
    /** [where it was, where it waits] of each entry moved aside */
    const replaced: [string, string][] = [];
    /** Where restored entries went */
    const placed: string[] = [];
    const putAside = (target: string) => {
      if (!fs.existsSync(target)) return;
      const waiting = path.join(aside, String(replaced.length));
      fs.mkdirSync(aside, { recursive: true });
      fs.renameSync(target, waiting);
      replaced.push([target, waiting]);
    };
    const place = (from: string, to: string) => {
      putAside(to);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.renameSync(from, to);
      placed.push(to);
    };
    try {
      await extract(file, work, parts);
      changing();
      try {
        if (parts.includes('world')) {
          const { mission } = this.options.origin();
          const dir = missionDir(serverDir, mission);
          for (const folder of worldFolders(serverDir, mission)) putAside(path.join(dir, folder));
          for (const folder of fs.readdirSync(path.join(work, 'world'))) place(path.join(work, 'world', folder), path.join(dir, folder));
        }
        // Each top-level entry of profiles/ is replaced as a whole; others stay.
        if (parts.includes('profiles')) {
          for (const entry of fs.readdirSync(path.join(work, 'profiles'))) place(path.join(work, 'profiles', entry), path.join(profilesDir(serverDir), entry));
        }
        if (parts.includes('access')) {
          for (const access of ACCESS) {
            const source = path.join(work, 'access', access);
            if (fs.existsSync(source)) place(source, path.join(serverDir, access));
          }
        }
      } catch (error) {
        for (const target of placed.reverse()) fs.rmSync(target, { recursive: true, force: true });
        for (const [target, waiting] of replaced.reverse()) fs.renameSync(waiting, target);
        throw error;
      }
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }
}

/**
 * What a backup leaves out below `dir` of `root`, as paths relative to `root`: symbolic links, and
 * of profiles/ the logs and dumps, which are runtime data, and native code, which `allows` refuses
 * in an archive since a restore could carry it back in.
 */
function leftOut(root: string, dir: string): string[] {
  return fs
    .readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true })
    .map((entry) => ({ entry, relative: path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/') }))
    .filter(({ entry, relative }) => entry.isSymbolicLink() || (dir === PROFILES && entry.isFile() && (isRuntimeFile(relative) || isNativeCode(relative))))
    .map(({ relative }) => relative);
}
