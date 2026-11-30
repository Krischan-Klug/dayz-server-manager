import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import type { z } from 'zod';
import {
  contentSchema,
  DEFAULT_CONTENT,
  DEFAULT_INSTANCE,
  instanceSchema,
  type ContentConfig,
  type InstanceConfig,
  type ServerConfig,
} from './schema.js';

function write(file: string, value: object): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, YAML.stringify(value));
}

/** Parses a YAML config file. Missing keys fall back to the defaults. */
function parse<T extends object>(file: string, schema: z.ZodType<T>, defaults: T): T {
  return schema.parse({ ...defaults, ...(YAML.parse(fs.readFileSync(file, 'utf8')) as object | null) });
}

/** Reads a config file, creating it from the defaults on first use. */
function read<T extends object>(file: string, schema: z.ZodType<T>, defaults: T): T {
  if (!fs.existsSync(file)) write(file, defaults);
  return parse(file, schema, defaults);
}

/** Reads and validates a content.yaml, wherever it lies. */
export const readContent = (file: string): ContentConfig => parse(file, contentSchema, DEFAULT_CONTENT);

/**
 * The two config files of an instance: its local settings and the settings of its content.
 * Files are read on every load, so edits on disk apply without a manager restart.
 */
export class ConfigStore {
  constructor(
    private readonly instanceFile: string,
    private readonly contentFile: string,
  ) {}

  load(): ServerConfig {
    return {
      instance: read(this.instanceFile, instanceSchema, DEFAULT_INSTANCE),
      content: read(this.contentFile, contentSchema, DEFAULT_CONTENT),
    };
  }

  saveInstance(next: unknown): InstanceConfig {
    const instance = instanceSchema.parse(next);
    write(this.instanceFile, instance);
    return instance;
  }

  saveContent(next: unknown): ContentConfig {
    const content = contentSchema.parse(next);
    write(this.contentFile, content);
    return content;
  }
}
