#!/usr/bin/env node
// Compares the catalogue with real settings files: every key in the files must be in the catalogue and every
// catalogued key should be in the files. Prints key paths only, never values (files can hold player data).
// Usage: node tools/expansion-settings/verify.mjs --profiles <profiles folder> --mission <mission folder> [--catalog file]

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const opts = { catalog: resolve(here, '../../src/modules/expansion/catalog.json'), profiles: null, mission: null };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) opts[argv[i].replace(/^--/, '')] = resolve(argv[++i]);
if (!opts.profiles || !opts.mission) {
  console.error('usage: verify.mjs --profiles <dir> --mission <dir> [--catalog file]');
  process.exit(2);
}

const catalog = JSON.parse(readFileSync(opts.catalog, 'utf8'));
let problems = 0;

const jsonKind = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
const fits = (kind, v) => {
  const k = jsonKind(v);
  switch (kind) {
    case 'bool': return k === 'boolean' || (k === 'number' && (v === 0 || v === 1));
    case 'int': return k === 'number' && Number.isInteger(v);
    case 'float': return k === 'number';
    case 'string': return k === 'string';
    case 'vector': return k === 'array' && v.length === 3;
    case 'array': return k === 'array' || k === 'null';
    case 'map': case 'object': return k === 'object' || k === 'null';
    default: return true;
  }
};

for (const file of catalog.files) {
  const base = file.root === 'profiles' ? opts.profiles : file.root === 'mission' ? opts.mission : null;
  const full = base && join(base, file.path);
  if (!full || !existsSync(full)) {
    console.log(`${file.root}/${file.path}: not on disk`);
    continue;
  }
  const data = JSON.parse(readFileSync(full, 'utf8'));
  const nodes = new Map(file.fields.map((f) => [f.path, f]));
  const extra = new Set();
  const missing = new Set();
  const types = new Set();
  const seenPrefixes = new Set();

  const walkObject = (prefix, obj) => {
    seenPrefixes.add(prefix);
    for (const [key, value] of Object.entries(obj)) {
      const p = prefix ? `${prefix}.${key}` : key;
      const node = nodes.get(p);
      if (!node) { extra.add(p); continue; }
      if (!fits(node.kind, value)) types.add(`${p} (${node.kind} in catalogue, ${jsonKind(value)} in file)`);
      walkValue(node, p, value);
    }
    for (const node of file.fields) {
      const parent = node.path.slice(0, Math.max(0, node.path.lastIndexOf('.')));
      if (parent === prefix && !(node.path.slice(prefix ? prefix.length + 1 : 0) in obj)) missing.add(node.path);
    }
  };
  const walkValue = (node, p, value) => {
    if (value === null || typeof value !== 'object') return;
    const isObj = (el) => el && typeof el === 'object' && !Array.isArray(el);
    // A null object reference is written as `{}`.
    if (node.kind === 'object') { if (Object.keys(value).length) walkObject(node.sameAs ?? p, value); }
    else if (node.kind === 'array') for (const el of value) { if (isObj(el)) walkObject(node.sameAs ?? `${p}[]`, el); }
    else if (node.kind === 'map') for (const el of Object.values(value)) { if (isObj(el)) walkObject(node.sameAs ?? `${p}{}`, el); }
  };
  walkObject('', data);

  const label = `${file.root}/${file.path}`;
  if (!extra.size && !missing.size && !types.size) {
    console.log(`${label}: ok (${file.fields.length} fields)`);
    continue;
  }
  problems++;
  console.log(`${label}:`);
  for (const p of [...extra].sort()) console.log(`  in file, not in catalogue: ${p}`);
  for (const p of [...missing].sort()) console.log(`  in catalogue, not in file: ${p}`);
  for (const p of [...types].sort()) console.log(`  type: ${p}`);
}
process.exit(problems ? 1 : 0);
