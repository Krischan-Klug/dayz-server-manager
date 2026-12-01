import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import type { ConfigState } from '../shared/types.js';
import { DEFAULT_CONTENT, DEFAULT_INSTANCE } from './defaults.js';
import { contentSchema, instanceSchema, type ContentConfig, type InstanceConfig } from './schema.js';

/**
 * instance.yaml as read from disk: top-level keys this version does not know, such as a setting a
 * newer or older version had, are dropped instead of stopping the manager, and are gone from the
 * file with the next save. Saves stay strict.
 */
const storedInstance = z.object(instanceSchema.shape);

function write(file: string, value: object): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, YAML.stringify(value));
}

/** Parses YAML text of a config file. Missing keys fall back to the defaults. */
const parse = <T extends object>(text: string, schema: z.ZodType<T>, defaults: T): T =>
  schema.parse({ ...defaults, ...(YAML.parse(text) as object | null) });

/** Changes with every change of the file, also one made on disk. */
const revisionOf = (text: string) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);

/** Reads a config file and its revision, creating it from the defaults on first use. */
function read<T extends object>(file: string, schema: z.ZodType<T>, defaults: T): { value: T; revision: string } {
  if (!fs.existsSync(file)) write(file, defaults);
  const text = fs.readFileSync(file, 'utf8');
  return { value: parse(text, schema, defaults), revision: revisionOf(text) };
}

/** Reads and validates a content.yaml, wherever it lies. */
export const readContent = (file: string): ContentConfig => parse(fs.readFileSync(file, 'utf8'), contentSchema, DEFAULT_CONTENT);

/**
 * The two config files of an instance: its local settings and the settings of its content.
 * Files are read on every load, so edits on disk apply without a manager restart.
 */
export class ConfigStore {
  constructor(
    private readonly instanceFile: string,
    private readonly contentFile: string,
  ) {}

  load(): ConfigState {
    const instance = read(this.instanceFile, storedInstance, DEFAULT_INSTANCE);
    const content = read(this.contentFile, contentSchema, DEFAULT_CONTENT);
    return { instance: instance.value, content: content.value, revisions: { instance: instance.revision, content: content.revision } };
  }

  /** With `revision`, the save is refused when the file changed since that revision was read. */
  saveInstance(next: unknown, revision?: string): InstanceConfig {
    return this.save(this.instanceFile, instanceSchema.parse(next), revision);
  }

  saveContent(next: unknown, revision?: string): ContentConfig {
    return this.save(this.contentFile, contentSchema.parse(next), revision);
  }

  private save<T extends object>(file: string, value: T, revision: string | undefined): T {
    if (revision !== undefined && revision !== revisionOf(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '')) {
      throw new HttpError(409, 'These settings were changed elsewhere. Reload to see the current version.', { stale: true });
    }
    write(file, value);
    return value;
  }
}
