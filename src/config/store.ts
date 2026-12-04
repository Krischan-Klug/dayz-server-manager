import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { ZodError, type z } from 'zod';
import { writeAtomic } from '../atomic.js';
import { HttpError } from '../errors.js';
import { messageOf } from '../shared/format.js';
import type { ConfigState } from '../shared/types.js';
import { DEFAULT_CONTENT, DEFAULT_INSTANCE } from './defaults.js';
import { contentSchema, instanceSchema, tolerant, type ContentConfig, type InstanceConfig } from './schema.js';

const storedInstance = tolerant(instanceSchema, DEFAULT_INSTANCE);
const storedContent = tolerant(contentSchema, DEFAULT_CONTENT);

const write = (file: string, value: object) => writeAtomic(file, YAML.stringify(value));

/** Changes with every change of a text, also one made on disk. */
export const revisionOf = (text: string) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);

/** Why a config file cannot be used, in one line. */
function problemOf(file: string, error: unknown): string {
  const issue = error instanceof ZodError ? error.issues[0] : undefined;
  // A YAML error shows the lines around the problem below its first line.
  const reason = issue ? `${issue.path.join('.') || 'file'}: ${issue.message}` : messageOf(error).split('\n')[0];
  return `${path.basename(file)} is not valid: ${reason}`;
}

/** The value of a config file's text as `schema` reads it; throws 422 with the problem in one line. */
function parse<T>(file: string, text: string, schema: z.ZodType<T>): T {
  try {
    return schema.parse(YAML.parse(text) ?? {});
  } catch (error) {
    throw new HttpError(422, problemOf(file, error));
  }
}

/**
 * Reads a copy of content.yaml, wherever it lies, as the live one is read: refused when a save
 * would not accept it. The live file is the store's alone.
 */
export const readContent = (file: string): ContentConfig => parse(file, fs.readFileSync(file, 'utf8'), storedContent);

/** Writes a copy of content.yaml, wherever it goes, as the live one is saved. */
export const writeContent = (file: string, content: ContentConfig): void => write(file, content);

interface Loaded<T> {
  /** Inode, change and modification time and size of the file this was read from */
  stamp: string;
  value: T;
  revision: string;
}

/**
 * The two config files of an instance: its local settings and the settings of its content.
 * Edits on disk apply without a manager restart.
 */
export class ConfigStore {
  // Loaded on every status poll and timer tick: a file is parsed again only when it changed on
  // disk. The inode changes with every atomic write and the change time with every other one, also
  // where a copy keeps the modification time and the size stays the same.
  private readonly loaded = new Map<string, Loaded<unknown>>();
  /** The stamp and the problem of a file that is invalid now */
  private readonly invalid = new Map<string, { stamp: string; problem: string }>();

  constructor(
    private readonly instanceFile: string,
    private readonly contentFile: string,
    /** Hears once that a file became invalid */
    private readonly log: (text: string) => void,
  ) {}

  /**
   * The config. A file that became invalid, by a hand edit for instance, is used as it was last
   * valid, so the running parts of the manager go on; `loadExact` names the problem.
   */
  load(): ConfigState {
    return this.loadAs(false);
  }

  /** The config as it is on disk: refuses with 422 and the reason while a file is invalid. For the config page. */
  loadExact(): ConfigState {
    return this.loadAs(true);
  }

  /** With `revision`, the save is refused when the file changed since that revision was read. */
  saveInstance(next: unknown, revision?: string): InstanceConfig {
    return this.save(this.instanceFile, instanceSchema.parse(next), revision);
  }

  saveContent(next: unknown, revision?: string): ContentConfig {
    return this.save(this.contentFile, contentSchema.parse(next), revision);
  }

  private loadAs(exact: boolean): ConfigState {
    const instance = this.read(this.instanceFile, storedInstance, DEFAULT_INSTANCE, exact);
    const content = this.read(this.contentFile, storedContent, DEFAULT_CONTENT, exact);
    return { instance: instance.value, content: content.value, revisions: { instance: instance.revision, content: content.revision } };
  }

  /** A config file and its revision, created from the defaults on first use. A copy: callers may change it. */
  private read<T>(file: string, schema: z.ZodType<T>, defaults: T, exact: boolean): { value: T; revision: string } {
    if (!fs.existsSync(file)) write(file, defaults as object);
    const { ino, ctimeMs, mtimeMs, size } = fs.statSync(file);
    const stamp = `${ino}:${ctimeMs}:${mtimeMs}:${size}`;
    let loaded = this.loaded.get(file) as Loaded<T> | undefined;
    if (loaded?.stamp !== stamp) {
      const known = this.invalid.get(file);
      let problem = known?.stamp === stamp ? known.problem : null;
      if (problem === null) {
        const text = fs.readFileSync(file, 'utf8');
        try {
          loaded = { stamp, value: parse(file, text, schema), revision: revisionOf(text) };
          this.loaded.set(file, loaded);
          this.invalid.delete(file);
        } catch (error) {
          problem = messageOf(error);
          if (loaded && known?.problem !== problem) this.log(`${problem}. Its last valid version is used until it is fixed.`);
          this.invalid.set(file, { stamp, problem });
        }
      }
      if (problem !== null && (exact || !loaded)) throw new HttpError(422, problem);
    }
    return { value: structuredClone(loaded!.value), revision: loaded!.revision };
  }

  private save<T extends object>(file: string, value: T, revision: string | undefined): T {
    if (revision !== undefined && revision !== revisionOf(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '')) {
      throw new HttpError(409, 'These settings were changed elsewhere. Reload to see the current version.', { stale: true });
    }
    write(file, value);
    return value;
  }
}
