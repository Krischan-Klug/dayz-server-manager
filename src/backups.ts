import fs from 'node:fs';
import path from 'node:path';
import { ArchiveDir, tar } from './archives.js';
import { HttpError } from './errors.js';
import type { Archive } from './shared/types.js';

const EXCLUDES = ['*.log', '*.RPT', '*.ADM', '*.mdmp'].map((pattern) => `--exclude=${pattern}`);

/** Archives of the world state: the mission's storage_* folders and profiles/ (without logs). */
export class Backups {
  readonly archives: ArchiveDir;

  constructor(
    dir: string,
    private readonly serverDir: string,
  ) {
    this.archives = new ArchiveDir(dir);
  }

  async create(mission: string, keep: number): Promise<Archive> {
    const entries = [...this.storageDirs(mission), 'profiles'].filter((entry) =>
      fs.existsSync(path.join(this.serverDir, entry)),
    );
    if (entries.length === 0) throw new HttpError(409, 'Nothing to back up yet');

    const file = this.archives.newFile();
    await tar('-czf', file, [...EXCLUDES, '-C', this.serverDir, ...entries]);
    this.archives.prune(keep);
    return this.archives.info(file);
  }

  /** Replaces the current world state. The server must be stopped. */
  async restore(name: string, mission: string): Promise<void> {
    const file = this.archives.fileOf(name);
    for (const dir of this.storageDirs(mission)) fs.rmSync(path.join(this.serverDir, dir), { recursive: true });
    await tar('-xzf', file, ['-C', this.serverDir]);
  }

  private storageDirs(mission: string): string[] {
    const missionDir = path.join(this.serverDir, 'mpmissions', mission);
    if (!fs.existsSync(missionDir)) return [];
    return fs
      .readdirSync(missionDir)
      .filter((entry) => entry.startsWith('storage_'))
      .map((entry) => `mpmissions/${mission}/${entry}`);
  }
}
