import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { writeSecretFile } from './secrets.js';
import { tempDir } from './testing.js';

describe('writeSecretFile', () => {
  it('replaces the file in one step, readable by its owner only', () => {
    const dir = tempDir();
    const file = path.join(dir, 'nested', 'secret');
    writeSecretFile(file, 'one');
    writeSecretFile(file, 'two');
    expect(fs.readFileSync(file, 'utf8')).toBe('two');
    expect(fs.readdirSync(path.dirname(file))).toEqual(['secret']);
    // Windows has no Unix modes.
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });
});
