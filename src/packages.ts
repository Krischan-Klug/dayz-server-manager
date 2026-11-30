import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { ArchiveDir, tar } from './archives.js';
import type { ConfigFiles } from './config/files.js';
import { readContent } from './config/store.js';
import { HttpError } from './errors.js';
import type { Archive, ContentDiff } from './shared/types.js';

const KEEP = 30;
const SETTINGS = 'content.yaml';
const FILES = 'files';
/** The only entries a package may contain. */
const ALLOWED_ENTRY = /^(\.\/)?(content\.yaml|files(\/.*)?)$/;

const readSettings = (dir: string) => readContent(path.join(dir, SETTINGS));

/**
 * Config packages: the whole configuration of an instance, `content.yaml` and `files/` laid out
 * like the server folder (the content's mission files and a snapshot of profiles/). The same
 * format serves as export, as import and as the local history. Bringing a package in is always
 * two steps: stage it to see what would change, then apply or discard it.
 */
export class Packages {
  readonly archives: ArchiveDir;

  constructor(
    private readonly contentDir: string,
    private readonly files: ConfigFiles,
    dir: string,
    private readonly stagingDir: string,
  ) {
    this.archives = new ArchiveDir(dir);
  }

  /** Saves the current configuration as a package. */
  async create(label?: string): Promise<Archive> {
    const work = `${this.stagingDir}.create`;
    fs.rmSync(work, { recursive: true, force: true });
    try {
      fs.mkdirSync(work, { recursive: true });
      const settings = path.join(this.contentDir, SETTINGS);
      if (fs.existsSync(settings)) fs.copyFileSync(settings, path.join(work, SETTINGS));
      this.files.snapshot(path.join(work, FILES));
      const entries = [SETTINGS, FILES].filter((entry) => fs.existsSync(path.join(work, entry)));
      const file = this.archives.newFile(label);
      await tar('-czf', file, ['-C', work, ...entries]);
      this.archives.prune(KEEP);
      return this.archives.info(file);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  /** Unpacks a package next to the content and reports what applying it would change. */
  async stage(archiveFile: string): Promise<ContentDiff> {
    this.discard();
    try {
      const entries = (await tar('-tzf', archiveFile)).split(/\r?\n/).filter(Boolean);
      if (entries.length === 0 || !entries.every((entry) => ALLOWED_ENTRY.test(entry))) throw new Error('unexpected entries');
      fs.mkdirSync(this.stagingDir, { recursive: true });
      await tar('-xzf', archiveFile, ['--no-same-owner', '-C', this.stagingDir]);
      readSettings(this.stagingDir);
    } catch {
      this.discard();
      throw new HttpError(400, 'This is not a valid config package');
    }
    return this.staged()!;
  }

  async stageUpload(data: Buffer): Promise<ContentDiff> {
    const upload = `${this.stagingDir}.upload`;
    fs.writeFileSync(upload, data);
    try {
      return await this.stage(upload);
    } finally {
      fs.rmSync(upload, { force: true });
    }
  }

  /** The difference between the staged package and the current configuration, or null when nothing is staged. */
  staged(): ContentDiff | null {
    if (!fs.existsSync(path.join(this.stagingDir, SETTINGS))) return null;
    return {
      ...this.files.diff(path.join(this.stagingDir, FILES)),
      settingsChanged: !isDeepStrictEqual(readSettings(this.stagingDir), readSettings(this.contentDir)),
    };
  }

  /** Takes over the staged package. The previous configuration is kept in the history. */
  async apply(): Promise<void> {
    if (!this.staged()) throw new HttpError(409, 'No package is staged');
    await this.create('before-import');
    this.files.restore(path.join(this.stagingDir, FILES));
    fs.mkdirSync(this.contentDir, { recursive: true });
    fs.copyFileSync(path.join(this.stagingDir, SETTINGS), path.join(this.contentDir, SETTINGS));
    this.discard();
  }

  discard(): void {
    fs.rmSync(this.stagingDir, { recursive: true, force: true });
  }
}
