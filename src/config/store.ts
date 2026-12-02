import crypto from 'node:crypto';
import fs from 'node:fs';
import YAML from 'yaml';
import type { z } from 'zod';
import { writeAtomic } from '../atomic.js';
import { HttpError } from '../errors.js';
import type { ConfigState } from '../shared/types.js';
import { DEFAULT_CONTENT, DEFAULT_INSTANCE } from './defaults.js';
import { contentSchema, instanceSchema, tolerant, type ContentConfig, type InstanceConfig } from './schema.js';

const storedInstance = tolerant(instanceSchema, DEFAULT_INSTANCE);
const storedContent = tolerant(contentSchema, DEFAULT_CONTENT);

const write = (file: string, value: object) => writeAtomic(file, YAML.stringify(value));

/** Changes with every change of the file, also one made on disk. */
const revisionOf = (text: string) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);

/** Reads and validates a content.yaml, wherever it lies. */
export const readContent = (file: string): ContentConfig => storedContent.parse(YAML.parse(fs.readFileSync(file, 'utf8')) ?? {});

interface Loaded<T> {
  /** Modification time and size of the file this was read from */
  stamp: string;
  value: T;
  revision: string;
}

/**
 * The two config files of an instance: its local settings and the settings of its content.
 * Edits on disk apply without a manager restart.
 */
export class ConfigStore {
  // Loaded on every status poll and timer tick: a file is parsed again only when its modification
  // time or size changed, which every write, also one by hand, does.
  private readonly loaded = new Map<string, Loaded<unknown>>();

  constructor(
    private readonly instanceFile: string,
    private readonly contentFile: string,
  ) {}

  load(): ConfigState {
    const instance = this.read(this.instanceFile, storedInstance, DEFAULT_INSTANCE);
    const content = this.read(this.contentFile, storedContent, DEFAULT_CONTENT);
    return { instance: instance.value, content: content.value, revisions: { instance: instance.revision, content: content.revision } };
  }

  /** With `revision`, the save is refused when the file changed since that revision was read. */
  saveInstance(next: unknown, revision?: string): InstanceConfig {
    return this.save(this.instanceFile, instanceSchema.parse(next), revision);
  }

  saveContent(next: unknown, revision?: string): ContentConfig {
    return this.save(this.contentFile, contentSchema.parse(next), revision);
  }

  /** A config file and its revision, created from the defaults on first use. A copy: callers may change it. */
  private read<T>(file: string, schema: z.ZodType<T>, defaults: T): { value: T; revision: string } {
    if (!fs.existsSync(file)) write(file, defaults as object);
    const { mtimeMs, size } = fs.statSync(file);
    const stamp = `${mtimeMs}:${size}`;
    let loaded = this.loaded.get(file) as Loaded<T> | undefined;
    if (loaded?.stamp !== stamp) {
      const text = fs.readFileSync(file, 'utf8');
      loaded = { stamp, value: schema.parse(YAML.parse(text) ?? {}), revision: revisionOf(text) };
      this.loaded.set(file, loaded);
    }
    return { value: structuredClone(loaded.value), revision: loaded.revision };
  }

  private save<T extends object>(file: string, value: T, revision: string | undefined): T {
    if (revision !== undefined && revision !== revisionOf(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '')) {
      throw new HttpError(409, 'These settings were changed elsewhere. Reload to see the current version.', { stale: true });
    }
    write(file, value);
    return value;
  }
}
