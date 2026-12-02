import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { writeAtomic } from './atomic.js';
import { tempDir } from './testing.js';

describe('writeAtomic', () => {
  it('creates the folder, replaces the content and leaves nothing beside the file', () => {
    const dir = tempDir();
    const file = path.join(dir, 'a/b/settings.yaml');
    writeAtomic(file, 'one');
    writeAtomic(file, 'two');
    expect(fs.readFileSync(file, 'utf8')).toBe('two');
    expect(fs.readdirSync(path.dirname(file))).toEqual(['settings.yaml']);
  });

  it('leaves the old content and no temporary file when the write fails', () => {
    const dir = tempDir();
    const file = path.join(dir, 'taken');
    fs.mkdirSync(path.join(file, 'inside'), { recursive: true });
    expect(() => writeAtomic(file, 'new')).toThrow();
    expect(fs.readdirSync(dir)).toEqual(['taken']);
    expect(fs.readdirSync(file)).toEqual(['inside']);
  });

  // Not on Windows (CI runs it on Linux): symbolic links there need administrator rights.
  it.skipIf(process.platform === 'win32')('replaces a link planted in its place instead of writing through it', () => {
    const dir = tempDir();
    const target = path.join(dir, 'outside.txt');
    const file = path.join(dir, 'players.json');
    fs.writeFileSync(target, 'untouched');
    fs.symlinkSync(target, file);
    writeAtomic(file, '[]');
    expect(fs.readFileSync(target, 'utf8')).toBe('untouched');
    expect(fs.lstatSync(file).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe('[]');
  });
});
