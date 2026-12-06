import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { walk } from './paths.js';

// The seam between the manager and the UI: the UI imports only src/shared/ of the manager, and
// src/shared/ imports nothing outside itself, so the UI's build never pulls in server code.

const ROOT = path.resolve(import.meta.dirname, '..');
const SHARED = path.join(ROOT, 'src/shared');
const UI = path.join(ROOT, 'ui');

/**
 * Every module a source file imports: `import … from`, `export … from`, side-effect and dynamic
 * imports, in any of the three quotes.
 */
const SPECIFIER =
  /\b(?:import|export)\s[^'"`;]*?\bfrom\s*(['"`])([^'"`]+)\1|\bimport\s*(['"`])([^'"`]+)\3|\bimport\(\s*(['"`])([^'"`]+)\5\s*\)/g;

/** Each import of the TypeScript files below `dir`, with the file it is in. */
function imports(dir: string): { file: string; specifier: string }[] {
  return walk(dir)
    .filter((name) => /\.tsx?$/.test(name))
    .flatMap((name) => {
      const file = path.join(dir, name);
      return [...fs.readFileSync(file, 'utf8').matchAll(SPECIFIER)].map((match) => ({ file, specifier: (match[2] ?? match[4] ?? match[6])! }));
    });
}

const inside = (folder: string, target: string) => target.startsWith(folder + path.sep);
const where = ({ file, specifier }: { file: string; specifier: string }) => `${path.relative(ROOT, file).replaceAll(path.sep, '/')}: ${specifier}`;

describe('imports', () => {
  it('keep src/shared to itself', () => {
    const found = imports(SHARED);
    expect(found.length).toBeGreaterThan(10);
    const outside = found.filter(({ file, specifier }) =>
      specifier.startsWith('.') ? !inside(SHARED, path.resolve(path.dirname(file), specifier)) : !(file.endsWith('.test.ts') && specifier === 'vitest'),
    );
    expect(outside.map(where)).toEqual([]);
  });

  it('let the UI reach into the manager only through src/shared', () => {
    const found = imports(UI);
    expect(found.some(({ file, specifier }) => inside(SHARED, path.resolve(path.dirname(file), specifier)))).toBe(true);
    const outside = found.filter(({ file, specifier }) => {
      if (!specifier.startsWith('.')) return false;
      const target = path.resolve(path.dirname(file), specifier);
      return !inside(UI, target) && !inside(SHARED, target);
    });
    expect(outside.map(where)).toEqual([]);
  });

  it('let the core reach the mod modules only through their registry', () => {
    const MODULES = path.join(ROOT, 'src/modules');
    const REGISTRY = path.join(MODULES, 'registry');
    const found = imports(path.join(ROOT, 'src')).filter(({ file }) => !inside(MODULES, file) && !file.endsWith('.test.ts'));
    const outside = found.filter(({ file, specifier }) => {
      const target = path.resolve(path.dirname(file), specifier).replace(/\.js$/, '');
      return specifier.startsWith('.') && inside(MODULES, target) && target !== REGISTRY;
    });
    expect(outside.map(where)).toEqual([]);
  });
});
