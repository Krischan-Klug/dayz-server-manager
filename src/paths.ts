import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from './errors.js';

/** Relative posix paths of all files below `root`. Symbolic links are left out, also links to folders. */
export function walk(root: string): string[] {
  const found: string[] = [];
  const visit = (dir: string, prefix: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile()) found.push(`${prefix}${entry.name}`);
      else if (entry.isDirectory()) visit(path.join(dir, entry.name), `${prefix}${entry.name}/`);
    }
  };
  if (fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) visit(root, '');
  return found.sort();
}

/** Joins a user-supplied relative path and refuses anything that leaves `root`. */
export function resolveInside(root: string, relative: string): string {
  const base = path.resolve(root);
  const full = path.resolve(base, relative);
  if (!full.startsWith(base + path.sep)) throw new HttpError(400, 'Invalid path');
  return full;
}
