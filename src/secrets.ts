// Secrets: values that give access (passwords, keys, tokens). The API never shows them and the log
// never prints them; the manager's own files of them live in the secrets volume.
import { createHash, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { z } from 'zod';
import { writeAtomic } from './atomic.js';
import { messageOf } from './shared/format.js';

/** Writes a file only its owner can read, atomically: readers see the old or the new content, never a part. */
export const writeSecretFile = (file: string, content: string) => writeAtomic(file, content, 0o600);

/**
 * Reads one of the manager's JSON files in the secrets volume, null when it does not exist. A file
 * that cannot be read stops the manager instead of being replaced with empty data, which would lose
 * accounts, users or hooks for good.
 */
export function readSecretFile<T>(file: string, schema: z.ZodType<T>): T | null {
  if (!fs.existsSync(file)) return null;
  try {
    return schema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (error) {
    throw new Error(
      `${file} cannot be read: ${error instanceof z.ZodError ? z.prettifyError(error) : messageOf(error)}. ` +
        'Repair it or put back a copy; the manager does not start without it, so that nothing in it is lost.',
    );
  }
}

/** Whether two secrets are the same, compared in a time that does not tell how much of one matches. */
export const sameSecret = (a: string, b: string): boolean => {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
};
