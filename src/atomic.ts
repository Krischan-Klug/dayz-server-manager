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

/**
 * Writes a file atomically and durably: readers see the old or the new content, never a part, and
 * after a power loss the file holds one of the two, never nothing. A link planted in its place is
 * replaced rather than followed.
 */
export function writeAtomic(file: string, content: string, mode?: number): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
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
