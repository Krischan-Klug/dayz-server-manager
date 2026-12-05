// A small reader for Enforce Script (DayZ's script language): tokens, preprocessor and the declarations that
// matter for settings classes (classes with their fields and methods, enums, typedefs and constants).
// It is not a compiler: method bodies are kept as token lists for the default-value interpreter.

const PUNCT = [
  '<<=', '>>=', '<<', '>>', '<=', '>=', '==', '!=', '&&', '||', '++', '--', '+=', '-=', '*=', '/=', '|=', '&=', '^=', '%=', '::',
];

/** Splits source text into tokens: { t: 'id'|'num'|'str'|'p'|'pp', v, line }. Comments are dropped. */
export function tokenize(src) {
  const out = [];
  let i = 0;
  let line = 1;
  let lineStart = true;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === '\n') { line++; i++; lineStart = true; continue; }
    if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v' || c === '﻿') { i++; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? n : end + 2;
      for (let k = i; k < stop; k++) if (src[k] === '\n') line++;
      i = stop;
      continue;
    }
    if (c === '#' && lineStart) {
      let j = i;
      let text = '';
      // A directive runs to the end of the line; a trailing comment is not part of it.
      while (j < n && src[j] !== '\n') {
        if (src[j] === '/' && (src[j + 1] === '/' || src[j + 1] === '*')) break;
        text += src[j++];
      }
      while (j < n && src[j] !== '\n') j++;
      out.push({ t: 'pp', v: text.trim(), line });
      i = j;
      continue;
    }
    lineStart = false;
    if (c === '"' || c === "'") {
      let j = i + 1;
      let s = '';
      while (j < n && src[j] !== c) {
        if (src[j] === '\\' && j + 1 < n) {
          const e = src[j + 1];
          s += e === 'n' ? '\n' : e === 't' ? '\t' : e === 'r' ? '\r' : e;
          j += 2;
        } else {
          if (src[j] === '\n') line++;
          s += src[j++];
        }
      }
      out.push({ t: 'str', v: s, line });
      i = j + 1;
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^(0[xX][0-9a-fA-F]+|(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)[fF]?/.exec(src.slice(i, i + 64));
      out.push({ t: 'num', v: m[1], line });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_]/.test(src[j])) j++;
      out.push({ t: 'id', v: src.slice(i, j), line });
      i = j;
      continue;
    }
    const p = PUNCT.find((op) => src.startsWith(op, i)) ?? c;
    out.push({ t: 'p', v: p, line });
    i += p.length;
  }
  return out;
}

/**
 * Applies #ifdef/#ifndef/#else/#endif/#define with a shared set of defines (files are processed in load
 * order, like the game does). Each kept token gets `cond`: the conditions on symbols outside `known` that
 * it depends on, so a field that only exists with some other mod can be reported.
 */
export function preprocess(tokens, defines, known) {
  const out = [];
  const stack = []; // { active, parentActive, cond }
  const active = () => stack.every((s) => s.active);
  const conds = () => stack.filter((s) => s.cond).map((s) => s.cond);
  for (const tok of tokens) {
    if (tok.t !== 'pp') {
      if (active()) out.push(stack.length && conds().length ? { ...tok, cond: conds() } : tok);
      continue;
    }
    const m = /^#\s*(\w+)\s*(.*)$/.exec(tok.v);
    if (!m) continue;
    const [, dir, rest] = m;
    const sym = rest.split(/\s+/)[0];
    if (dir === 'ifdef' || dir === 'ifndef') {
      const on = defines.has(sym) === (dir === 'ifdef');
      stack.push({ active: on, cond: known(sym) ? null : `${dir === 'ifdef' ? '' : '!'}${sym}`, sym });
    } else if (dir === 'else') {
      const top = stack.at(-1);
      if (top) {
        top.active = !top.active;
        if (top.cond) top.cond = top.cond.startsWith('!') ? top.cond.slice(1) : `!${top.cond}`;
      }
    } else if (dir === 'endif') {
      stack.pop();
    } else if (dir === 'define') {
      if (active()) defines.add(sym);
    } else if (dir === 'undef') {
      if (active()) defines.delete(sym);
    } else if (dir === 'if' || dir === 'elif') {
      // Not used by Expansion's settings; treat as false so nothing unknown slips in.
      if (dir === 'if') stack.push({ active: false, cond: `#if ${rest}` });
      else if (stack.length) stack.at(-1).active = false;
    }
  }
  return out;
}

/** Cursor over a token list. */
class Cursor {
  constructor(tokens, pos = 0, end = tokens.length) {
    this.toks = tokens;
    this.i = pos;
    this.end = end;
  }
  peek(k = 0) { return this.i + k < this.end ? this.toks[this.i + k] : undefined; }
  is(v, k = 0) { const t = this.peek(k); return t !== undefined && t.t !== 'str' && t.v === v; }
  next() { return this.toks[this.i++]; }
  done() { return this.i >= this.end; }
  expect(v) {
    const t = this.next();
    if (!t || t.v !== v) throw new Error(`expected ${v} at line ${t?.line}, got ${t?.v}`);
    return t;
  }
  /** Skips a balanced group starting at the current opening token; returns [start, end) of its inside. */
  skipGroup() {
    const open = this.next().v;
    const close = { '{': '}', '(': ')', '[': ']' }[open];
    const start = this.i;
    let depth = 1;
    while (this.i < this.end) {
      const t = this.next();
      if (t.t === 'str') continue;
      if (t.v === open) depth++;
      else if (t.v === close && --depth === 0) return [start, this.i - 1];
    }
    throw new Error(`unbalanced ${open}`);
  }
}

export { Cursor };

const MODIFIERS = new Set([
  'static', 'const', 'private', 'protected', 'public', 'override', 'proto', 'native', 'event', 'external', 'volatile',
  'sealed', 'owned', 'notnull', 'out', 'inout', 'local', 'reference', 'void_t', 'modded',
]);
const REF_MODIFIERS = new Set(['ref', 'autoptr']);

/** Parses a type at the cursor: { name, args: [type], ref }. Splits `>>` when closing nested generics. */
export function parseType(cur) {
  let ref = false;
  while (cur.peek() && cur.peek().t === 'id' && (REF_MODIFIERS.has(cur.peek().v) || MODIFIERS.has(cur.peek().v))) {
    if (REF_MODIFIERS.has(cur.next().v)) ref = true;
  }
  const nameTok = cur.next();
  if (!nameTok || nameTok.t !== 'id') throw new Error(`type expected at line ${nameTok?.line}`);
  const type = { name: nameTok.v, args: [], ref };
  if (cur.is('<')) {
    cur.next();
    for (;;) {
      if (cur.is('Class') && cur.peek(1)?.t === 'id') cur.next(); // template parameter declaration `Class T`
      type.args.push(parseType(cur));
      const t = cur.peek();
      if (t.v === ',') { cur.next(); continue; }
      if (t.v === '>') { cur.next(); break; }
      if (t.v === '>>') { cur.toks[cur.i] = { ...t, v: '>' }; break; }
      if (t.v === '>>=') { cur.toks[cur.i] = { ...t, v: '>=' }; break; }
      throw new Error(`bad generic at line ${t.line}: ${t.v}`);
    }
  }
  if (cur.is('[') && cur.is(']', 1)) { // `float[]`: a dynamic array
    cur.next();
    cur.next();
    return { name: 'array', args: [type], ref };
  }
  return type;
}

export const typeText = (ty) => (ty.args.length ? `${ty.name}<${ty.args.map(typeText).join(',')}>` : ty.name);

/** Reads attributes like [NonSerialized()] before a member. */
function readAttributes(cur) {
  const attrs = [];
  while (cur.is('[')) {
    const [s, e] = cur.skipGroup();
    const id = cur.toks.slice(s, e).find((t) => t.t === 'id');
    if (id) attrs.push(id.v);
  }
  return attrs;
}

/**
 * Parses one file's tokens into declarations. Returns { classes: [], enums: [], typedefs: [], consts: [] }.
 * Class: { name, base, modded, fields: [], methods: [], statics: [] }.
 * Field: { name, type, init: [s,e] | null, attrs, mods, cond, line }.
 * Method: { name, params: [{ type, name, def: [s,e] | null }], body: [s,e] | null }.
 */
export function parseFile(tokens, file) {
  const res = { classes: [], enums: [], typedefs: [], consts: [], file, tokens };
  const cur = new Cursor(tokens);
  while (!cur.done()) {
    const t = cur.peek();
    try {
      if (t.v === ';') { cur.next(); continue; }
      if (t.v === '[') { readAttributes(cur); continue; }
      let modded = false;
      let k = 0;
      while (cur.peek(k)?.t === 'id' && (cur.peek(k).v === 'modded' || cur.peek(k).v === 'sealed')) {
        if (cur.peek(k).v === 'modded') modded = true;
        k++;
      }
      if (cur.is('class', k)) {
        cur.i += k + 1;
        res.classes.push(parseClass(cur, modded));
        continue;
      }
      if (t.v === 'enum') { cur.next(); res.enums.push(parseEnum(cur)); continue; }
      if (t.v === 'typedef') {
        cur.next();
        const type = parseType(cur);
        const name = cur.next().v;
        cur.expect(';');
        res.typedefs.push({ name, type });
        continue;
      }
      // Global declaration: function or (const) variable.
      const decl = parseMember(cur);
      if (decl?.kind === 'field' && decl.mods.includes('const')) res.consts.push(...decl.fields);
    } catch (err) {
      throw new Error(`${file}: ${err.message}`);
    }
  }
  return res;
}

function parseEnum(cur) {
  const name = cur.next().v;
  if (cur.is(':') || cur.is('extends')) { cur.next(); cur.next(); }
  const [s, e] = cur.skipGroup();
  if (cur.is(';')) cur.next();
  const members = [];
  const inner = new Cursor(cur.toks, s, e);
  while (!inner.done()) {
    const id = inner.next();
    if (id.t !== 'id') continue;
    let init = null;
    if (inner.is('=')) {
      inner.next();
      const start = inner.i;
      let depth = 0;
      while (!inner.done() && !(depth === 0 && inner.is(','))) {
        const tk = inner.next();
        if (tk.v === '(') depth++;
        else if (tk.v === ')') depth--;
      }
      init = [start, inner.i];
    }
    if (inner.is(',')) inner.next();
    members.push({ name: id.v, init });
  }
  return { name, members, tokens: cur.toks };
}

function parseClass(cur, modded) {
  const name = cur.next().v;
  if (cur.is('<')) { // template class
    let depth = 0;
    do {
      const t = cur.next();
      if (t.v === '<') depth++;
      else if (t.v === '>') depth--;
      else if (t.v === '>>') depth -= 2;
    } while (depth > 0);
  }
  let base = null;
  if (cur.is(':') || cur.is('extends')) {
    cur.next();
    base = typeText(parseType(cur));
  }
  if (cur.is(';')) { cur.next(); return { name, base, modded, forward: true, fields: [], methods: [], statics: [] }; }
  const [s, e] = cur.skipGroup();
  if (cur.is(';')) cur.next();
  const cls = { name, base, modded, fields: [], methods: [], statics: [], tokens: cur.toks };
  const inner = new Cursor(cur.toks, s, e);
  while (!inner.done()) {
    if (inner.is(';')) { inner.next(); continue; }
    if (inner.is('class') || (inner.is('enum'))) throw new Error(`nested type in ${name}`);
    const m = parseMember(inner);
    if (!m) continue;
    if (m.kind === 'method') cls.methods.push(m);
    else if (m.mods.includes('static')) cls.statics.push(...m.fields);
    else cls.fields.push(...m.fields);
  }
  return cls;
}

/** Parses a member/global declaration: a method (with or without body) or one or more variables. */
function parseMember(cur) {
  const attrs = readAttributes(cur);
  while (cur.is(';')) cur.next(); // `[NonSerialized()];` still applies to the next member
  const mods = [];
  while (cur.peek()?.t === 'id' && MODIFIERS.has(cur.peek().v)) mods.push(cur.next().v);
  const startTok = cur.peek();
  if (!startTok) return null;
  // Destructor `void ~Name()` or constructor without return type `Name()`.
  let type;
  if (cur.is('(', 1)) {
    type = { name: 'void', args: [], ref: false };
  } else {
    type = parseType(cur);
  }
  if (cur.is('~')) cur.next();
  const nameTok = cur.next();
  if (!nameTok || nameTok.t !== 'id') throw new Error(`name expected at line ${nameTok?.line} (${nameTok?.v})`);
  if (cur.is('(')) {
    const [ps, pe] = cur.skipGroup();
    const params = parseParams(cur.toks, ps, pe);
    let body = null;
    if (cur.is('{')) body = cur.skipGroup();
    else if (cur.is(';')) cur.next();
    return { kind: 'method', name: nameTok.v, params, body, mods, attrs, line: nameTok.line };
  }
  const fields = [];
  let name = nameTok;
  for (;;) {
    let arraySize = null;
    if (cur.is('[')) {
      const [as, ae] = cur.skipGroup();
      arraySize = cur.toks.slice(as, ae).map((t) => t.v).join('');
    }
    let init = null;
    if (cur.is('=')) {
      cur.next();
      init = readInit(cur);
    }
    fields.push({ name: name.v, type, init, attrs, mods, cond: name.cond ?? startTok.cond ?? null, line: name.line, arraySize });
    if (cur.is(',')) { cur.next(); name = cur.next(); continue; }
    // Enforce accepts a declaration without `;` when the next one starts on a new line.
    if (!cur.is(';') && (cur.done() || cur.is('}') || cur.peek().line > name.line)) break;
    cur.expect(';');
    break;
  }
  return { kind: 'field', fields, mods };
}

/** Reads an initializer up to `,` or `;` at depth 0; generic types after `new` are skipped as types. */
function readInit(cur) {
  const start = cur.i;
  let depth = 0;
  while (!cur.done()) {
    const t = cur.peek();
    if (t.t !== 'str') {
      if (depth === 0 && (t.v === ',' || t.v === ';')) break;
      if (t.v === 'new') { cur.next(); parseType(cur); continue; }
      if (t.v === '(' || t.v === '{' || t.v === '[') depth++;
      else if (t.v === ')' || t.v === '}' || t.v === ']') depth--;
    }
    cur.next();
  }
  return [start, cur.i];
}

function parseParams(toks, s, e) {
  const params = [];
  const cur = new Cursor(toks, s, e);
  while (!cur.done()) {
    while (cur.peek()?.t === 'id' && (MODIFIERS.has(cur.peek().v))) cur.next();
    if (cur.done()) break;
    const type = parseType(cur);
    const name = cur.next();
    if (cur.is('[')) cur.skipGroup();
    let def = null;
    if (cur.is('=')) {
      cur.next();
      def = readInit(cur);
    }
    params.push({ type, name: name?.v, def });
    if (cur.is(',')) cur.next();
  }
  return params;
}
