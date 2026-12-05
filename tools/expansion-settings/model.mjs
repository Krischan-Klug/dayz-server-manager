// The parsed scripts of one or more mods: classes (with modded parts merged), enums, typedefs, constants.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseFile, preprocess, tokenize } from './enforce.mjs';
import { readPbo } from './pbo.mjs';

const PRIMITIVES = new Set(['bool', 'int', 'float', 'string', 'vector', 'auto', 'typename', 'Class', 'void']);

/** Vanilla typedefs that Expansion's settings use (the game's own scripts are not read). */
const VANILLA_TYPEDEFS = {
  TStringArray: 'array<string>',
  TIntArray: 'array<int>',
  TFloatArray: 'array<float>',
  TBoolArray: 'array<bool>',
  TVectorArray: 'array<vector>',
  TStringSet: 'set<string>',
  TIntSet: 'set<int>',
  TStringIntMap: 'map<string,int>',
  TStringStringMap: 'map<string,string>',
  TIntStringMap: 'map<int,string>',
};

const LAYERS = ['Common', '1_Core', '2_GameLib', '3_Game', '4_World', '5_Mission'];
const layerOf = (name) => {
  const i = LAYERS.findIndex((l) => name.split('/').includes(l));
  return i < 0 ? LAYERS.length : i;
};

/** Symbols the game defines on a dedicated server of the given version (DAYZ_1_<n> for every n up to it). */
export function engineDefines(gameVersion) {
  const [major, minor] = gameVersion.split('.').map(Number);
  const set = new Set(['SERVER']);
  for (let n = 0; n <= minor; n++) set.add(`DAYZ_${major}_${String(n).padStart(2, '0')}`).add(`DAYZ_${major}_${n}`);
  return set;
}

/** Debug and development switches are off on a release server and are not worth reporting as conditions. */
const isDebugSymbol = (s) => /DEBUG|TRACE|DIAG|DEVELOPER|LOGGING|PROFIL|_TEST/.test(s);

export class Model {
  /**
   * @param addonDirs folders with .pbo files, in load order
   * @param gameVersion e.g. "1.30"
   */
  constructor(addonDirs, gameVersion) {
    this.warnings = [];
    this.classes = new Map(); // name -> { name, base, parts: [] }
    this.enums = new Map(); // name -> { name, kind, members, tokens }
    this.typedefs = new Map(); // name -> type
    this.consts = new Map(); // name -> field
    this.files = [];
    this.pbos = [];
    this.staticCache = new Map();
    this.load(addonDirs, gameVersion);
  }

  load(addonDirs, gameVersion) {
    const sources = [];
    for (const dir of addonDirs) {
      const pbos = readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.pbo')).sort();
      for (const pbo of pbos) {
        const { entries } = readPbo(join(dir, pbo), (n) => n.toLowerCase().endsWith('.c'));
        if (entries.length) this.pbos.push(pbo);
        for (const e of entries) sources.push({ pbo, name: e.name, text: e.data.toString('utf8') });
      }
    }
    // Load order: preload PBOs (defines) first, then by script layer, then PBO and path.
    const preload = (s) => (/^0_/.test(s.pbo) ? 0 : 1);
    sources.sort((a, b) => preload(a) - preload(b) || layerOf(a.name) - layerOf(b.name) || cmp(a.pbo, b.pbo) || cmp(a.name, b.name));
    const tokenized = sources.map((s) => ({ ...s, tokens: tokenize(s.text) }));
    // Every symbol Expansion defines somewhere counts as known: its state follows from the scripts.
    const ownSymbols = new Set();
    for (const s of tokenized) for (const t of s.tokens) if (t.t === 'pp') { const m = /^#\s*define\s+(\w+)/.exec(t.v); if (m) ownSymbols.add(m[1]); }
    const defines = engineDefines(gameVersion);
    const known = (sym) => defines.has(sym) || ownSymbols.has(sym) || /^DAYZ_\d/.test(sym) || isDebugSymbol(sym);
    for (const s of tokenized) {
      const toks = preprocess(s.tokens, defines, known);
      let parsed;
      try {
        parsed = parseFile(toks, `${s.pbo}/${s.name}`);
      } catch (err) {
        this.warnings.push(`parse: ${err.message}`);
        continue;
      }
      this.files.push(parsed);
      for (const td of parsed.typedefs) this.typedefs.set(td.name, td.type);
      for (const c of parsed.consts) this.consts.set(c.name, { ...c, toks: parsed.tokens });
      for (const en of parsed.enums) this.enums.set(en.name, { ...en, kind: 'enum' });
      for (const cls of parsed.classes) {
        if (cls.forward) continue;
        if (cls.modded) {
          const target = this.classes.get(cls.name);
          if (!target) continue; // a modded game class: the game's own scripts are not read
          target.parts.push(cls);
        } else {
          if (this.classes.has(cls.name)) this.warnings.push(`class defined twice: ${cls.name}`);
          this.classes.set(cls.name, { name: cls.name, base: cls.base, parts: [cls] });
        }
      }
    }
    this.definesUsed = defines;
    // Classes that only hold `static const int` values act as enums (e.g. modes stored as int).
    for (const c of this.classes.values()) {
      const statics = c.parts.flatMap((p) => p.statics);
      const ints = statics.filter((s) => s.mods.includes('const') && s.type.name === 'int');
      const hasFields = c.parts.some((p) => p.fields.length);
      if (!c.base && !hasFields && ints.length >= 2 && ints.length === statics.length) {
        this.enums.set(c.name, { name: c.name, kind: 'constants', members: ints.map((s) => ({ name: s.name, init: s.init })), tokens: c.parts[0].tokens, isClass: true });
      }
    }
  }

  isTypeName(name) {
    return PRIMITIVES.has(name) || this.classes.has(name) || this.enums.has(name) || this.typedefs.has(name) ||
      name in VANILLA_TYPEDEFS || ['array', 'map', 'set', 'ref', 'autoptr'].includes(name);
  }

  /** Normalised type: { kind, element?, key?, value?, class?, enum?, text }. */
  resolveType(type, depth = 0) {
    if (depth > 20) return { kind: 'unknown', text: type.name };
    const name = type.name;
    if (['bool', 'int', 'float', 'string', 'vector'].includes(name)) return { kind: name, text: name };
    if (name === 'array' || name === 'set') {
      const element = this.resolveType(type.args[0], depth + 1);
      return { kind: name, element, text: `${name}<${element.text}>` };
    }
    if (name === 'map') {
      const key = this.resolveType(type.args[0], depth + 1);
      const value = this.resolveType(type.args[1], depth + 1);
      return { kind: 'map', key, value, text: `map<${key.text},${value.text}>` };
    }
    if (this.typedefs.has(name)) return this.resolveType(this.typedefs.get(name), depth + 1);
    if (name in VANILLA_TYPEDEFS) return this.resolveType(parseTypeText(VANILLA_TYPEDEFS[name]), depth + 1);
    const en = this.enums.get(name);
    if (en && !en.isClass) return { kind: 'enum', enum: name, text: 'int' };
    if (this.classes.has(name)) {
      // A class that extends array<…> or map<…> is stored as that container.
      const root = this.chain(name)[0];
      if (root.base && /^(array|map|set)</.test(root.base)) return this.resolveType(parseTypeText(root.base), depth + 1);
      return { kind: 'class', class: name, text: name };
    }
    return { kind: 'unknown', text: name };
  }

  /** The class and its bases, base first. */
  chain(name) {
    const out = [];
    const seen = new Set();
    for (let c = this.classes.get(name); c && !seen.has(c.name); c = c.base ? this.classes.get(c.base.replace(/<.*/, '')) : undefined) {
      seen.add(c.name);
      out.unshift(c);
    }
    return out;
  }

  /** Fields declared by a class (all its parts), with their token list and owner. */
  ownFields(cls) {
    return cls.parts.flatMap((p) => p.fields.map((f) => ({ ...f, toks: p.tokens, owner: cls.name })));
  }

  /** All instance fields of a class in serialization order (bases first), as JsonSerializer writes them. */
  serializedFields(name) {
    return this.chain(name).flatMap((c) => this.ownFields(c)).filter((f) => !f.attrs.includes('NonSerialized'));
  }

  field(className, name) {
    for (const c of this.chain(className).reverse()) {
      const f = this.ownFields(c).find((x) => x.name === name);
      if (f) return f;
    }
    return undefined;
  }

  /** Every definition of a method in a class (parts in mod order), as method records. */
  defs(cls, name) {
    const out = [];
    cls.parts.forEach((p, partIndex) => {
      for (const m of p.methods) if (m.name === name) out.push({ ...m, toks: p.tokens, ownerClass: cls.name, partIndex });
    });
    return out;
  }

  /**
   * The method a call on an instance of className runs (most derived, last modded part). `args` (a count or
   * the argument values) picks among overloads.
   */
  method(className, name, args) {
    for (const c of this.chain(className).reverse()) {
      const defs = this.defs(c, name);
      if (defs.length) return pickOverload(defs, args);
    }
    return undefined;
  }

  /** What `super.name()` inside method m refers to: an earlier modded part, else the base class. */
  superMethod(m, name) {
    const cls = this.classes.get(m.ownerClass);
    const earlier = this.defs(cls, name).filter((d) => d.partIndex < m.partIndex);
    if (earlier.length) return earlier.at(-1);
    return cls.base ? this.method(cls.base.replace(/<.*/, ''), name) : undefined;
  }

  /** Value of a static constant of a class (or enum member). */
  staticValue(className, name, interp) {
    if (!className) return undefined;
    const en = this.enums.get(className);
    if (en) return this.enumValues(en, interp).get(name);
    for (const c of this.chain(className).reverse()) {
      for (const p of c.parts) {
        const s = p.statics.find((x) => x.name === name);
        if (s) return this.evalCached(`${c.name}.${name}`, s, p.tokens, c.name, interp);
      }
    }
    return undefined;
  }

  constValue(name, interp) {
    const c = this.consts.get(name);
    return c ? this.evalCached(name, c, c.toks, null, interp) : undefined;
  }

  evalCached(key, decl, toks, cls, interp) {
    if (this.staticCache.has(key)) return this.staticCache.get(key);
    let value;
    if (decl.init) {
      this.staticCache.set(key, undefined); // guards against cycles
      try {
        value = interp.evalRange(toks, decl.init, { self: null, cls, locals: new Map() });
      } catch {
        value = undefined;
      }
    }
    this.staticCache.set(key, value);
    return value;
  }

  /** Member values of an enum (or constants class), in declaration order. */
  enumValues(en, interp) {
    if (en.values) return en.values;
    const values = new Map();
    let next = 0;
    for (const m of en.members) {
      let v = next;
      if (m.init) {
        try {
          v = interp.evalRange(en.tokens, m.init, { self: null, cls: en.isClass ? en.name : null, locals: values });
        } catch {
          v = undefined;
        }
      }
      values.set(m.name, v);
      if (typeof v === 'number') next = v + 1;
    }
    en.values = values;
    return values;
  }
}

function pickOverload(defs, args) {
  if (args === undefined || defs.length === 1) return defs.at(-1);
  const argc = Array.isArray(args) ? args.length : args;
  let fits = defs.filter((d) => d.params.filter((p) => !p.def).length <= argc && argc <= d.params.length);
  if (Array.isArray(args) && fits.length > 1) {
    const matches = (d) => args.every((a, i) => {
      const t = d.params[i]?.type.name;
      if (typeof a === 'string') return t === 'string';
      if (typeof a === 'number' || typeof a === 'boolean') return ['int', 'float', 'bool'].includes(t);
      return true;
    });
    if (fits.some(matches)) fits = fits.filter(matches);
  }
  return (fits.length ? fits : defs).at(-1);
}

function parseTypeText(text) {
  const m = /^(\w+)(?:<(.*)>)?$/.exec(text);
  const args = [];
  const inner = m[2] ?? '';
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= inner.length; i++) {
    const c = inner[i];
    if (c === '<') depth++;
    else if (c === '>') depth--;
    else if (i === inner.length || (c === ',' && depth === 0)) {
      if (i > start) args.push(parseTypeText(inner.slice(start, i).trim()));
      start = i + 1;
    }
  }
  return { name: m[1], args, ref: false };
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
