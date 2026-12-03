import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Flushes a folder's entries to disk. Windows cannot open a folder for that; there the rename alone has to do. */
function syncFolder(dir: string): void {
  if (process.platform === 'win32') return;
  const handle = fs.openSync(dir, 'r');
  try {
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
}

/** The temporary sibling a file is written to before it takes the file's place. */
export const tempName = (file: string) => `${file}.${randomBytes(6).toString('hex')}.tmp`;

/** Whether a file, by its name, is a temporary sibling that a write left behind when the manager was killed in the middle of it. */
export const isLeftover = (file: string) => /\.[0-9a-f]{12}\.tmp$/.test(file);

/**
 * Writes a file atomically and durably: readers see the old or the new content, never a part, and
 * after a power loss the file holds one of the two, never nothing. A link planted in its place is
 * replaced rather than followed.
 */
export function writeAtomic(file: string, content: string, mode?: number): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = tempName(file);
  try {
    const handle = fs.openSync(temp, 'w', mode);
    try {
      fs.writeFileSync(handle, content);
      fs.fsyncSync(handle);
    } finally {
      fs.closeSync(handle);
    }
    fs.renameSync(temp, file);
    syncFolder(path.dirname(file));
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

/** Copies a file in one step: the target is the old or the new file, never a part, like `writeAtomic`. */
export function copyAtomic(source: string, target: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = tempName(target);
  try {
    fs.copyFileSync(source, temp);
    fs.renameSync(temp, target);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}
