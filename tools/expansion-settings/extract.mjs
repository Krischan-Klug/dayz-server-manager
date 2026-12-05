#!/usr/bin/env node
// Extracts a typed catalogue of DayZ Expansion's settings files from the mod's script PBOs.
// Usage: node tools/expansion-settings/extract.mjs <mod folder>... [--out <file>] [--game 1.30]
// A mod folder is e.g. `@dayz-expansion-bundle` (with addons/ and mod.cpp). See README.md.

import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Interpreter, Unresolved, classOf, isInstance, isMap } from './interpret.mjs';
import { Model } from './model.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const opts = { mods: [], out: resolve(here, '../../src/modules/expansion/catalog.json'), game: '1.30' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') opts.out = resolve(argv[++i]);
    else if (argv[i] === '--game') opts.game = argv[++i];
    else opts.mods.push(resolve(argv[i]));
  }
  if (!opts.mods.length) {
    console.error('usage: extract.mjs <mod folder>... [--out file] [--game 1.30]');
    process.exit(2);
  }
  return opts;
}

/** `version = "1.9.87";` from a mod folder's mod.cpp. */
function modVersion(modDir) {
  const file = join(modDir, 'mod.cpp');
  if (!existsSync(file)) return null;
  return /\bversion\s*=\s*"([^"]+)"/.exec(readFileSync(file, 'utf8'))?.[1] ?? null;
}

/** Where a settings class saves itself: the path expression of `ExpansionJsonFileParser<Class>.Save(path, …)`. */
function savePath(model, interp, cls) {
  for (const part of cls.parts) {
    const toks = part.tokens;
    for (const m of part.methods) {
      if (!m.body) continue;
      for (let i = m.body[0]; i < m.body[1] - 6; i++) {
        if (toks[i].v !== 'ExpansionJsonFileParser' || toks[i + 1].v !== '<' || toks[i + 2].v !== cls.name || toks[i + 3].v !== '>') continue;
        if (toks[i + 4].v !== '.' || !/^Save(Ex)?$/.test(toks[i + 5].v) || toks[i + 6].v !== '(') continue;
        let e = i + 7;
        let depth = 0;
        while (!(depth === 0 && toks[e].v === ',')) {
          if (toks[e].v === '(') depth++;
          else if (toks[e].v === ')') depth--;
          e++;
        }
        const path = interp.evalRange(toks, [i + 7, e], { self: null, cls: cls.name, locals: new Map() });
        return String(path).replaceAll('\\', '/');
      }
    }
  }
  return null;
}

function splitRoot(path) {
  let m = /^\$profile:(.*)$/.exec(path);
  if (m) return { root: 'profiles', path: m[1] };
  m = /^\$mission:(.*)$/.exec(path);
  if (m) return { root: 'mission', path: m[1] };
  return { root: 'unknown', path };
}

/**
 * How the scripts use each member name `x.Name`: the numbers it is compared with (`== 2`, `>= 1`), whether
 * it is compared with something else (an enum, a variable), and whether it is used as a condition
 * (`if (s.Name)`, `!s.Name`, `s.Name && …`).
 */
function usage(model) {
  const out = new Map();
  const get = (name) => {
    if (!out.has(name)) out.set(name, { nums: new Set(), other: false, cond: 0, enums: new Set() });
    return out.get(name);
  };
  const cmp = new Set(['==', '!=', '<', '>', '<=', '>=']);
  const logic = new Set(['&&', '||']);
  for (const f of model.files) {
    const t = f.tokens;
    for (let i = 1; i < t.length - 1; i++) {
      if (t[i].t !== 'id' || t[i - 1].v !== '.') continue;
      const u = get(t[i].v);
      const next = t[i + 1];
      if (next.t === 'p' && cmp.has(next.v)) {
        let k = i + 2;
        let sign = 1;
        if (t[k]?.v === '-') { sign = -1; k++; }
        if (t[k]?.t === 'num' && t[k + 1]?.v !== '.') u.nums.add(sign * Number(t[k].v));
        else {
          u.other = true;
          if (t[k]?.t === 'id' && t[k + 1]?.v === '.' && model.enums.has(t[k].v)) u.enums.add(t[k].v);
        }
        continue;
      }
      // typename.EnumToString(Enum, x.Name)
      if (next.v === ')' && t[i - 3]?.v === ',' && model.enums.has(t[i - 4]?.v) && t[i - 5]?.v === '(' && t[i - 6]?.v === 'EnumToString') u.enums.add(t[i - 4].v);
      // Start of the member chain `a.b().Name`: walk back over ids, dots and call parentheses.
      let s = i;
      while (s > 1 && (t[s - 1].v === '.' || t[s - 1].t === 'id' || t[s - 1].v === ')')) {
        if (t[s - 1].v === ')') {
          let depth = 0;
          let k = s - 1;
          for (; k >= 0; k--) { if (t[k].v === ')') depth++; else if (t[k].v === '(' && --depth === 0) break; }
          s = k;
          continue;
        }
        s--;
      }
      const before = t[s - 1];
      if (before?.v === '!' || logic.has(before?.v) || logic.has(next.v)) u.cond++;
      else if (next.v === ')' && before?.v === '(' && ['if', 'while'].includes(t[s - 2]?.v)) u.cond++;
    }
  }
  return out;
}

/** Names that hold amounts, times or ids, never a switch. */
const AMOUNT = /(Min|Max|Count|Amount|Price|Cost|Fine|Hour|Minute|Second|Time|Delay|Cooldown|Rate|Size|Radius|Distance|Level|ID|Id|Index|Requirement|Reputation|Version|Number|Limit|Color|Chance|Mode|Type)/;

/** Turns interpreter values into JSON: instances become objects of their serialized fields. */
function toJson(model, v) {
  if (v === undefined) return undefined;
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => toJson(model, x));
  if (isMap(v)) return Object.fromEntries([...v].map(([k, x]) => [String(k), toJson(model, x)]));
  if (isInstance(v)) {
    const o = {};
    for (const f of model.serializedFields(classOf(v))) o[f.name] = toJson(model, v[f.name]);
    return o;
  }
  return null;
}

const LONG_TEXT = 80;
const hasLongText = (v) => (typeof v === 'string' ? v.length > LONG_TEXT : v !== null && typeof v === 'object' && Object.values(v).some(hasLongText));

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const addonDirs = opts.mods.map((m) => (existsSync(join(m, 'addons')) ? join(m, 'addons') : m));
  const model = new Model(addonDirs, opts.game);
  const interp = new Interpreter(model);
  const used = usage(model);

  const settingsClasses = [...model.classes.values()].filter((c) => {
    const chain = model.chain(c.name).map((x) => x.name);
    return chain[0] === 'ExpansionSettingBase' && chain.length > 1;
  });

  const usedEnums = new Set();
  const files = [];
  const problems = [];

  for (const cls of settingsClasses) {
    let path;
    try {
      path = savePath(model, interp, cls);
    } catch (err) {
      problems.push(`${cls.name}: save path not resolved (${err.message})`);
      continue;
    }
    if (!path) continue; // a base or legacy version class, not written to disk

    // The default instance: constructor, then Defaults().
    let instance = null;
    try {
      instance = interp.instantiate(cls.name);
      const defaults = model.method(cls.name, 'Defaults', 0);
      if (defaults) interp.call(instance, defaults, []);
    } catch (err) {
      if (!(err instanceof Unresolved)) throw err;
      problems.push(`${cls.name}: defaults not run (${err.message})`);
    }
    const version = model.staticValue(cls.name, 'VERSION', interp) ?? null;

    const fields = [];
    const walk = (className, prefix, value, stack, elementDefaults) => {
      for (const f of model.serializedFields(className)) {
        const t = model.resolveType(f.type);
        const p = prefix ? `${prefix}.${f.name}` : f.name;
        const node = { path: p, type: f.arraySize ? `${t.text}[${f.arraySize}]` : t.text, kind: kindOf(t) };
        if (f.cond) node.requires = [...new Set(f.cond)].sort();
        // The enum of an int: its declared type, else `Field = Enum.X` in the defaults, else the one enum
        // the scripts compare it with.
        const compareEnums = used.get(f.name)?.enums;
        const enumName = t.kind === 'enum' ? t.enum : interp.enumHints.get(f.owner)?.get(f.name) ??
          (compareEnums?.size === 1 ? [...compareEnums][0] : undefined);
        if (enumName && (t.kind === 'enum' || t.kind === 'int')) { node.enum = enumName; usedEnums.add(enumName); }
        if (t.kind === 'array' || t.kind === 'set') node.element = t.element.text;
        if (t.kind === 'map') { node.key = t.key.text; node.value = t.value.text; }
        if (t.kind === 'unknown') problems.push(`${cls.name}: ${p} has unknown type ${t.text}`);

        const own = value && isInstance(value) ? value[f.name] : undefined;
        if (own !== undefined && !(t.kind === 'class' && own !== null)) {
          // Expansion's own prose (book rules, descriptions) stays out of this repo: only short values.
          const json = toJson(model, own);
          if (hasLongText(json)) node.defaultOmitted = 'contains Expansion\'s text';
          else node.default = json;
          if (interp.uncertain.get(classOf(value))?.has(f.name)) node.defaultUncertain = true;
        } else if (own === undefined && value && isInstance(value) && interp.uncertain.get(classOf(value))?.has(f.name)) {
          node.defaultUncertain = true;
        }
        if (elementDefaults) node.defaultIsForNewElement = true;

        if (/colou?r/i.test(f.name) && (t.kind === 'int' || t.kind === 'string')) node.color = t.kind === 'int' ? 'argb-int' : 'hex-rrggbbaa';
        if (t.kind === 'int' && !node.enum && !AMOUNT.test(f.name)) {
          // An int the scripts only use as a switch: compared with 0/1 at most, used as a condition.
          const u = used.get(f.name);
          const def = node.default;
          if (u && u.cond > 0 && !u.other && [...u.nums].every((x) => x === 0 || x === 1) && (def === 0 || def === 1 || def === undefined)) node.boolLike = true;
        }
        fields.push(node);

        // Structure of nested classes and of array/map elements.
        const sub = t.kind === 'class' ? t : (t.kind === 'array' || t.kind === 'set') ? t.element : t.kind === 'map' ? t.value : null;
        if (sub?.kind === 'class') {
          const ancestor = stack.find((x) => x.class === sub.class);
          if (ancestor) { node.sameAs = ancestor.prefix; continue; } // recursive: elements repeat an outer level
          const suffix = t.kind === 'class' ? '' : t.kind === 'map' ? '{}' : '[]';
          let subValue = null;
          let forNew = elementDefaults;
          if (t.kind === 'class' && own && isInstance(own)) subValue = own;
          else if (t.kind !== 'class' || own === null) {
            // A new element as its class creates it without arguments, where that works.
            try { subValue = interp.instantiate(sub.class); forNew = t.kind !== 'class' || elementDefaults; } catch (err) { if (!(err instanceof Unresolved)) throw err; }
          }
          walk(sub.class, p + suffix, subValue, [...stack, { class: sub.class, prefix: p + suffix }], forNew);
        }
      }
    };
    walk(cls.name, '', instance, [{ class: cls.name, prefix: '' }], false);

    files.push({ ...splitRoot(path), class: cls.name, version, fields });
  }

  // Settings file names the scripts mention that no settings class writes.
  const written = new Set(files.map((f) => f.path.split('/').pop()));
  const mentioned = new Set();
  for (const f of model.files) for (const t of f.tokens) if (t.t === 'str' && /Settings\.json$/.test(t.v)) mentioned.add(t.v.split(/[\\/]/).pop());
  const notWritten = [...mentioned].filter((n) => !written.has(n)).sort();

  const enums = {};
  for (const name of [...usedEnums].sort()) {
    const en = model.enums.get(name);
    if (!en) continue;
    enums[name] = { kind: en.kind, values: Object.fromEntries(model.enumValues(en, interp)) };
  }

  files.sort((a, b) => (a.root + a.path < b.root + b.path ? -1 : 1));
  const catalog = {
    $comment: 'Generated by tools/expansion-settings/extract.mjs from DayZ Expansion\'s scripts. Do not edit by hand.',
    expansion: { version: opts.mods.map(modVersion).find(Boolean) ?? null, game: opts.game },
    files,
    enums,
  };
  mkdirSync(dirname(opts.out), { recursive: true });
  writeFileSync(opts.out, `${JSON.stringify(catalog, null, 2)}\n`);

  const total = files.reduce((n, f) => n + f.fields.length, 0);
  console.log(`Expansion ${catalog.expansion.version ?? '?'}: ${files.length} files, ${total} fields, ${Object.keys(enums).length} enums -> ${opts.out}`);
  if (notWritten.length) console.log(`Settings file names in the scripts that no settings class writes: ${notWritten.join(', ')}`);
  for (const w of [...model.warnings, ...problems].sort()) console.log(`warning: ${w}`);
}

function kindOf(t) {
  if (t.kind === 'enum') return 'int';
  if (t.kind === 'class') return 'object';
  if (t.kind === 'set') return 'array';
  return t.kind;
}

main();
