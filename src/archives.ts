import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from './errors.js';
import type { Archive } from './shared/types.js';

const NAME = /^[\w-]+\.tar\.gz$/;

/**
 * Runs the system `tar` on `archive` and resolves with its stdout. The archive is addressed
 * relative to its folder, because GNU tar reads a colon in the name as a remote host.
 */
export function tar(mode: string, archive: string, args: string[] = []): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('tar', [mode, path.basename(archive), ...args], {
      cwd: path.dirname(archive),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.once('error', reject);
    child.once('close', (code) => (code === 0 ? resolve(stdout) : reject(new Error(`tar: ${stderr.trim() || code}`))));
  });
}

/** A folder of timestamped `.tar.gz` files. Shared by world backups and config packages. */
export class ArchiveDir {
  constructor(private readonly dir: string) {}

  /** Newest first. */
  list(): Archive[] {
    if (!fs.existsSync(this.dir)) return [];
    return fs
      .readdirSync(this.dir)
      .filter((name) => NAME.test(name))
      .map((name) => {
        const stat = fs.statSync(path.join(this.dir, name));
        return { name, size: stat.size, createdAt: stat.mtime.toISOString() };
      })
      .sort((a, b) => b.name.localeCompare(a.name));
  }

  fileOf(name: string): string {
    const file = path.join(this.dir, name);
    if (!NAME.test(name) || !fs.existsSync(file)) throw new HttpError(404, 'Archive not found');
    return file;
  }

  /** Path for a new archive named after the local time, e.g. `2026-11-30_16-00-21_label.tar.gz`. */
  newFile(label = ''): string {
    fs.mkdirSync(this.dir, { recursive: true });
    // sv-SE formats as "YYYY-MM-DD HH:MM:SS".
    const stamp = new Date().toLocaleString('sv-SE').replace(' ', '_').replaceAll(':', '-');
    const suffix = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return path.join(this.dir, `${stamp}${suffix ? `_${suffix}` : ''}.tar.gz`);
  }

  info(file: string): Archive {
    return this.list().find((archive) => archive.name === path.basename(file))!;
  }

  remove(name: string): void {
    fs.rmSync(this.fileOf(name));
  }

  /** Deletes all but the newest `keep` archives. */
  prune(keep: number): void {
    for (const old of this.list().slice(keep)) fs.rmSync(path.join(this.dir, old.name));
  }
}
