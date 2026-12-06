// A tiny interpreter for the default values of settings classes: it creates an instance like the game does
// (field initializers, constructors) and runs Defaults(). It understands assignments, `new`, literals,
// constants, enums, array/map inserts and calls of the class's own methods. Anything else (game API calls,
// loops, conditions it cannot decide) is skipped, and the fields it would have touched are marked uncertain.

import { Cursor, parseType } from './enforce.mjs';

export class Unresolved extends Error {}

const CLASS = Symbol('class');
const MAP = Symbol('map');

export const isInstance = (v) => v !== null && typeof v === 'object' && v[CLASS] !== undefined;
export const classOf = (v) => v[CLASS];
export const isMap = (v) => v instanceof Map;

const RETURN = Symbol('return');
const BREAK = Symbol('break');

export class Interpreter {
  /** @param model the parsed scripts (see model.mjs): classes, enums, typedefs, consts. */
  constructor(model) {
    this.model = model;
    this.steps = 0;
    this.uncertain = new Map(); // className -> Set(field)
    this.enumHints = new Map(); // className -> Map(field -> enumName)
  }

  markUncertain(obj, field) {
    if (!isInstance(obj) || !field) return;
    const cls = obj[CLASS];
    if (!this.uncertain.has(cls)) this.uncertain.set(cls, new Set());
    this.uncertain.get(cls).add(field);
  }

  // ---- instances ------------------------------------------------------------------------------------

  zero(type) {
    const t = this.model.resolveType(type);
    switch (t.kind) {
      case 'bool': return false;
      case 'int': case 'float': case 'enum': return 0;
      case 'string': return '';
      case 'vector': return [0, 0, 0];
      default: return null;
    }
  }

  newOf(type, args) {
    const t = this.model.resolveType(type);
    if (t.kind === 'array' || t.kind === 'set') return [];
    if (t.kind === 'map') return new Map();
    if (t.kind === 'class') return this.instantiate(t.class, args);
    throw new Unresolved(`new ${t.kind}`);
  }

  instantiate(className, args = []) {
    const chain = this.model.chain(className);
    if (!chain.length) throw new Unresolved(`unknown class ${className}`);
    const obj = { [CLASS]: className };
    for (const cls of chain) {
      for (const f of this.model.ownFields(cls)) obj[f.name] = this.zero(f.type);
    }
    for (const cls of chain) {
      for (const f of this.model.ownFields(cls)) {
        if (!f.init) continue;
        try {
          obj[f.name] = this.coerce(f.type, this.evalRange(f.toks, f.init, { self: obj, cls: f.owner, locals: new Map() }));
        } catch (err) {
          if (!(err instanceof Unresolved)) throw err;
          this.markUncertain(obj, f.name);
        }
      }
    }
    // Constructors run base first; only the most derived one receives the arguments. Modded parts of a
    // class add constructors that run after the original one.
    for (const cls of chain) {
      for (const ctor of this.model.defs(cls, cls.name)) this.call(obj, ctor, cls.name === className ? args : []);
    }
    return obj;
  }

  coerce(type, v) {
    const t = this.model.resolveType(type);
    if (v === null || v === undefined) return v;
    if (t.kind === 'int' || t.kind === 'enum') return typeof v === 'boolean' ? Number(v) : Math.trunc(v);
    if (t.kind === 'bool') return Boolean(v);
    if (t.kind === 'float') return typeof v === 'boolean' ? Number(v) : v;
    if (t.kind === 'vector' && typeof v === 'string') return v.trim().split(/[\s,]+/).map(Number);
    return v;
  }

  // ---- methods --------------------------------------------------------------------------------------

  /** Runs a method (as found by model.method) on obj with evaluated args. */
  call(obj, m, args) {
    if (!m.body) return undefined;
    if (++this.steps > 2_000_000) throw new Error('step limit');
    const locals = new Map();
    m.params.forEach((p, i) => {
      let v = args[i];
      if (v === undefined && p.def) v = this.evalRange(m.toks, p.def, { self: obj, cls: m.ownerClass, locals: new Map(), method: m });
      locals.set(p.name, v);
    });
    const ctx = { self: obj, cls: m.ownerClass, locals, method: m };
    const r = this.execBlock(m.toks, m.body[0], m.body[1], ctx);
    return r && r.kind === RETURN ? r.value : undefined;
  }

  execBlock(toks, s, e, ctx) {
    const cur = new Cursor(toks, s, e);
    while (!cur.done()) {
      const r = this.execStatement(cur, ctx);
      if (r) return r;
    }
    return undefined;
  }

  /** Executes one statement; returns a control signal or undefined. Unresolvable statements are skipped. */
  execStatement(cur, ctx) {
    const t = cur.peek();
    if (t.v === ';') { cur.next(); return undefined; }
    if (t.v === '{') {
      const [s, e] = cur.skipGroup();
      return this.execBlock(cur.toks, s, e, ctx);
    }
    if (t.t === 'id') {
      switch (t.v) {
        case 'if': return this.execIf(cur, ctx);
        case 'for': case 'foreach': case 'while': case 'switch': {
          cur.next();
          const [cs, ce] = cur.skipGroup();
          const bodyStart = cur.i;
          this.skipStatement(cur);
          // A loop or switch is not run: every field it would assign is uncertain.
          this.markAssigned(cur.toks, cs, cur.i, ctx, bodyStart);
          return undefined;
        }
        case 'do': {
          cur.next();
          const s = cur.i;
          this.skipStatement(cur);
          cur.expect('while');
          cur.skipGroup();
          if (cur.is(';')) cur.next();
          this.markAssigned(cur.toks, s, cur.i, ctx);
          return undefined;
        }
        case 'return': {
          cur.next();
          const s = cur.i;
          this.skipToSemicolon(cur);
          let value;
          if (cur.i - 1 > s) {
            try { value = this.evalRange(cur.toks, [s, cur.i - 1], ctx); } catch (err) { if (!(err instanceof Unresolved)) throw err; }
          }
          return { kind: RETURN, value };
        }
        case 'break': case 'continue': cur.next(); if (cur.is(';')) cur.next(); return { kind: BREAK };
        default: break;
      }
    }
    const s = cur.i;
    this.skipToSemicolon(cur);
    const range = [s, cur.i - 1];
    try {
      this.execSimple(cur.toks, range, ctx);
    } catch (err) {
      if (!(err instanceof Unresolved)) throw err;
      this.markAssigned(cur.toks, range[0], range[1], ctx);
    }
    return undefined;
  }

  execIf(cur, ctx) {
    cur.next();
    const [cs, ce] = cur.skipGroup();
    let cond;
    try {
      cond = this.evalRange(cur.toks, [cs, ce], ctx);
    } catch (err) {
      if (!(err instanceof Unresolved)) throw err;
      cond = undefined;
    }
    const thenStart = cur.i;
    this.skipStatement(cur);
    const thenEnd = cur.i;
    let elseStart = null;
    let elseEnd = null;
    if (cur.is('else')) {
      cur.next();
      elseStart = cur.i;
      this.skipStatement(cur);
      elseEnd = cur.i;
    }
    if (cond === undefined) {
      this.markAssigned(cur.toks, thenStart, thenEnd, ctx);
      if (elseStart !== null) this.markAssigned(cur.toks, elseStart, elseEnd, ctx);
      return undefined;
    }
    if (cond) return this.execBlock(cur.toks, thenStart, thenEnd, ctx);
    if (elseStart !== null) return this.execBlock(cur.toks, elseStart, elseEnd, ctx);
    return undefined;
  }

  skipToSemicolon(cur) {
    let depth = 0;
    while (!cur.done()) {
      const t = cur.next();
      if (t.t === 'str') continue;
      if (t.v === '(' || t.v === '{' || t.v === '[') depth++;
      else if (t.v === ')' || t.v === '}' || t.v === ']') depth--;
      else if (t.v === ';' && depth === 0) return;
    }
  }

  skipStatement(cur) {
    const t = cur.peek();
    if (!t) return;
    if (t.v === '{') { cur.skipGroup(); return; }
    if (t.t === 'id' && (t.v === 'if')) {
      cur.next(); cur.skipGroup(); this.skipStatement(cur);
      if (cur.is('else')) { cur.next(); this.skipStatement(cur); }
      return;
    }
    if (t.t === 'id' && ['for', 'foreach', 'while', 'switch'].includes(t.v)) { cur.next(); cur.skipGroup(); this.skipStatement(cur); return; }
    this.skipToSemicolon(cur);
  }

  /** Marks fields of `this` that a skipped token range assigns or changes (directly or via own methods). */
  markAssigned(toks, s, e, ctx, _bodyStart) {
    for (let i = s; i < e; i++) {
      const t = toks[i];
      if (t.t !== 'id') continue;
      const prev = toks[i - 1];
      if (prev && prev.v === '.' && toks[i - 2]?.v !== 'this') continue;
      if (ctx.locals.has(t.v)) continue;
      if (isInstance(ctx.self) && Object.hasOwn(ctx.self, t.v)) this.markUncertain(ctx.self, t.v);
    }
  }

  /** A declaration, assignment or call. */
  execSimple(toks, [s, e], ctx) {
    const cur = new Cursor(toks, s, e);
    // Local declaration: Type name [= expr]
    if (this.looksLikeDeclaration(cur)) {
      const type = parseType(cur);
      for (;;) {
        const name = cur.next().v;
        let value = this.zero(type);
        if (cur.is('=')) {
          cur.next();
          const vs = cur.i;
          let depth = 0;
          while (!cur.done() && !(depth === 0 && cur.is(','))) {
            const tk = cur.next();
            if (tk.v === '(' || tk.v === '{' || tk.v === '[') depth++;
            else if (tk.v === ')' || tk.v === '}' || tk.v === ']') depth--;
          }
          try {
            value = this.coerce(type, this.evalRange(toks, [vs, cur.i], ctx));
          } catch (err) {
            if (!(err instanceof Unresolved)) throw err;
            value = undefined; // unknown local: using it later fails, which marks the target uncertain
          }
        }
        ctx.locals.set(name, value);
        if (cur.is(',')) { cur.next(); continue; }
        break;
      }
      return;
    }
    const p = new ExprParser(this, toks, s, e, ctx);
    unresolvedOnSyntax(() => p.statement());
  }

  looksLikeDeclaration(cur) {
    const t0 = cur.peek();
    if (!t0 || t0.t !== 'id') return false;
    if (['auto', 'ref', 'autoptr'].includes(t0.v)) return true;
    if (!this.model.isTypeName(t0.v)) return false;
    let k = 1;
    if (cur.is('<', k)) {
      let depth = 0;
      for (; cur.peek(k); k++) {
        const v = cur.peek(k).v;
        if (v === '<') depth++;
        else if (v === '>') depth--;
        else if (v === '>>') depth -= 2;
        if (depth <= 0) { k++; break; }
      }
    }
    const nameTok = cur.peek(k);
    return nameTok?.t === 'id' && (cur.is('=', k + 1) || cur.is(';', k + 1) || cur.peek(k + 1) === undefined || cur.is(',', k + 1));
  }

  evalRange(toks, [s, e], ctx) {
    const p = new ExprParser(this, toks, s, e, ctx);
    const v = unresolvedOnSyntax(() => p.expr());
    if (!p.cur.done()) throw new Unresolved(`trailing tokens at line ${p.cur.peek().line}`);
    return v;
  }
}

/** Syntax this interpreter does not know counts as unresolved, not as a failure of the whole run. */
function unresolvedOnSyntax(fn) {
  try {
    return fn();
  } catch (err) {
    if (err instanceof Unresolved || err.message === 'step limit') throw err;
    throw new Unresolved(err.message);
  }
}

/** An lvalue: where an assignment goes. */
class Ref {
  constructor(get, set, owner, field) {
    this.get = get;
    this.set = set;
    this.owner = owner;
    this.field = field;
  }
}

const BINARY = [
  ['||'], ['&&'], ['|'], ['^'], ['&'], ['==', '!='], ['<', '>', '<=', '>='], ['<<', '>>'], ['+', '-'], ['*', '/', '%'],
];

class ExprParser {
  constructor(interp, toks, s, e, ctx) {
    this.in = interp;
    this.m = interp.model;
    this.cur = new Cursor(toks, s, e);
    this.ctx = ctx;
  }

  statement() {
    const lhs = this.postfix(true);
    const t = this.cur.peek();
    if (!t) {
      if (lhs instanceof Ref) lhs.get();
      return;
    }
    const ops = { '=': null, '+=': '+', '-=': '-', '*=': '*', '/=': '/', '|=': '|', '&=': '&' };
    if (t.v in ops && lhs instanceof Ref) {
      this.cur.next();
      // Record `Field = Enum.VALUE` so the field can name its enum.
      const rs = this.cur.i;
      const rhsToks = this.cur.toks.slice(rs, this.cur.end);
      let v = this.expr();
      if (ops[t.v]) v = this.binop(ops[t.v], lhs.get(), v);
      if (rhsToks.length === 3 && rhsToks[1].v === '.' && this.m.enums.has(rhsToks[0].v) && lhs.owner) {
        const cls = classOf(lhs.owner);
        if (!this.in.enumHints.has(cls)) this.in.enumHints.set(cls, new Map());
        this.in.enumHints.get(cls).set(lhs.field, rhsToks[0].v);
      }
      lhs.set(v);
      if (!this.cur.done()) throw new Unresolved('trailing');
      return;
    }
    if (t.v === '++' || t.v === '--') {
      this.cur.next();
      lhs.set(lhs.get() + (t.v === '++' ? 1 : -1));
      return;
    }
    throw new Unresolved(`statement at line ${t.line}`);
  }

  expr() {
    const v = this.binary(0);
    if (this.cur.is('?')) throw new Unresolved('ternary');
    return v;
  }

  binary(level) {
    if (level >= BINARY.length) return this.unary();
    let v = this.binary(level + 1);
    for (;;) {
      const t = this.cur.peek();
      if (!t || t.t === 'str' || !BINARY[level].includes(t.v)) return v;
      this.cur.next();
      const r = this.binary(level + 1);
      v = this.binop(t.v, v, r);
    }
  }

  binop(op, a, b) {
    if (a === undefined || b === undefined) throw new Unresolved('undefined operand');
    switch (op) {
      case '+': return typeof a === 'string' || typeof b === 'string' ? String(a) + String(b) : a + b;
      case '-': return a - b;
      case '*': return a * b;
      case '/': if (b === 0) throw new Unresolved('div0'); return Number.isInteger(a) && Number.isInteger(b) ? Math.trunc(a / b) : a / b;
      case '%': return a % b;
      case '|': return a | b;
      case '&': return a & b;
      case '^': return a ^ b;
      case '<<': return a << b;
      case '>>': return a >> b;
      case '==': return a === b;
      case '!=': return a !== b;
      case '<': return a < b;
      case '>': return a > b;
      case '<=': return a <= b;
      case '>=': return a >= b;
      case '&&': return Boolean(a) && Boolean(b);
      case '||': return Boolean(a) || Boolean(b);
      default: throw new Unresolved(op);
    }
  }

  unary() {
    const t = this.cur.peek();
    if (t && t.t === 'p') {
      if (t.v === '-') { this.cur.next(); return -this.val(this.unary()); }
      if (t.v === '+') { this.cur.next(); return this.val(this.unary()); }
      if (t.v === '!') { this.cur.next(); return !this.val(this.unary()); }
      if (t.v === '~') { this.cur.next(); return ~this.val(this.unary()); }
    }
    return this.val(this.postfix(false));
  }

  val(v) {
    const r = v instanceof Ref ? v.get() : v;
    if (r === undefined) throw new Unresolved('unknown value');
    return r;
  }

  args() {
    this.cur.expect('(');
    const args = [];
    while (!this.cur.is(')')) {
      args.push(this.expr());
      if (this.cur.is(',')) this.cur.next();
    }
    this.cur.expect(')');
    return args;
  }

  /** Primary with member access, calls and indexing. Returns a Ref for assignable places. */
  postfix() {
    let v = this.primary();
    for (;;) {
      if (this.cur.is('.')) {
        this.cur.next();
        const name = this.cur.next().v;
        if (this.cur.is('(')) {
          const args = this.args();
          v = this.callMember(v, name, args);
        } else {
          v = this.member(v, name);
        }
        continue;
      }
      if (this.cur.is('[')) {
        this.cur.next();
        const idx = this.expr();
        this.cur.expect(']');
        const base = this.val(v);
        v = new Ref(() => base[idx], (x) => { base[idx] = x; });
        continue;
      }
      return v;
    }
  }

  member(v, name) {
    if (v && v.static) {
      // Enum value, or static constant of a class.
      const value = this.m.staticValue(v.static, name, this.in);
      if (value === undefined) throw new Unresolved(`${v.static}.${name}`);
      return value;
    }
    const obj = this.val(v);
    if (!isInstance(obj) || !Object.hasOwn(obj, name)) throw new Unresolved(`member ${name}`);
    return new Ref(() => obj[name], (x) => {
      const f = this.m.field(classOf(obj), name);
      obj[name] = f ? this.in.coerce(f.type, x) : x;
    }, obj, name);
  }

  callMember(v, name, args) {
    if (v && v.static) {
      if (name === 'Cast' || name === 'CastTo') return args[0];
      if (v.static === 'Math') return mathCall(name, args);
      if (v.static === 'EnScript' && name === 'SetClassVar' && isInstance(args[0]) && Object.hasOwn(args[0], args[1])) {
        args[0][args[1]] = args[3];
        return true;
      }
      if (v.static === 'ExpansionColor' && name === 'ARGBToHex') return argbToHex(args[0]);
      throw new Unresolved(`${v.static}.${name}()`);
    }
    if (v && v.super) {
      const m = this.m.superMethod(this.ctx.method, name);
      if (!m) return undefined;
      return this.in.call(this.ctx.self, m, args);
    }
    const target = this.val(v);
    if (Array.isArray(target)) return arrayCall(target, name, args);
    if (isMap(target)) return mapCall(target, name, args);
    if (typeof target === 'string') return stringCall(target, name, args);
    if (isInstance(target)) {
      const m = this.m.method(classOf(target), name, args);
      if (!m) throw new Unresolved(`method ${name}`);
      return this.in.call(target, m, args);
    }
    throw new Unresolved(`call ${name}`);
  }

  primary() {
    const t = this.cur.next();
    if (!t) throw new Unresolved('eof');
    if (t.t === 'num') return /^0x/i.test(t.v) ? parseInt(t.v, 16) : Number(t.v);
    if (t.t === 'str') return t.v;
    if (t.v === '(') {
      // Cast `(Type) x` is not used in settings defaults; treat parentheses as grouping.
      const v = this.expr();
      this.cur.expect(')');
      return v;
    }
    if (t.v === '{') {
      const list = [];
      while (!this.cur.is('}')) {
        list.push(this.expr());
        if (this.cur.is(',')) this.cur.next();
      }
      this.cur.expect('}');
      return list;
    }
    if (t.t !== 'id') throw new Unresolved(`token ${t.v}`);
    switch (t.v) {
      case 'true': return true;
      case 'false': return false;
      case 'null': case 'NULL': return null;
      case 'this': return this.ctx.self;
      case 'super': return { super: true };
      case 'new': {
        const type = parseType(this.cur);
        const args = this.cur.is('(') ? this.args() : [];
        return this.in.newOf(type, args);
      }
      default: break;
    }
    const name = t.v;
    if (this.cur.is('(')) {
      const args = this.args();
      const builtin = globalCall(name, args);
      if (builtin !== NONE) return builtin;
      const m = isInstance(this.ctx.self) ? this.m.method(classOf(this.ctx.self), name, args) : undefined;
      if (m) return this.in.call(this.ctx.self, m, args);
      throw new Unresolved(`call ${name}`);
    }
    if (this.ctx.locals.has(name)) {
      const locals = this.ctx.locals;
      return new Ref(() => locals.get(name), (x) => locals.set(name, x));
    }
    const self = this.ctx.self;
    if (isInstance(self) && Object.hasOwn(self, name)) {
      return new Ref(() => self[name], (x) => {
        const f = this.m.field(classOf(self), name);
        self[name] = f ? this.in.coerce(f.type, x) : x;
      }, self, name);
    }
    const st = this.m.staticValue(this.ctx.cls, name, this.in);
    if (st !== undefined) return st;
    const g = this.m.constValue(name, this.in);
    if (g !== undefined) return g;
    if (name in VANILLA_CONSTANTS) return VANILLA_CONSTANTS[name];
    if (this.m.enums.has(name) || this.m.classes.has(name) || name === 'Math' || name === 'EnScript') return { static: name };
    throw new Unresolved(`identifier ${name}`);
  }
}

const NONE = Symbol('none');

/** Constants of the game's own scripts that Expansion's defaults use (the game's scripts are not read). */
const VANILLA_CONSTANTS = {
  COLOR_WHITE: argbValue(255, 255, 255, 255),
  COLOR_BLACK: argbValue(255, 0, 0, 0),
  COLOR_RED: argbValue(255, 242, 38, 19),
  COLOR_GREEN: argbValue(255, 46, 204, 113),
  COLOR_BLUE: argbValue(255, 75, 119, 190),
  COLOR_YELLOW: argbValue(255, 247, 202, 24),
};

function argbValue(a, r, g, b) {
  return ((a & 255) << 24) | ((r & 255) << 16) | ((g & 255) << 8) | (b & 255);
}

/** Expansion writes colors as hex RRGGBBAA. */
function argbToHex(c) {
  const hex = (n) => (n & 255).toString(16).toUpperCase().padStart(2, '0');
  return hex(c >> 16) + hex(c >> 8) + hex(c) + hex(c >>> 24);
}

function globalCall(name, args) {
  switch (name) {
    case 'Vector': return [args[0], args[1], args[2]];
    case 'ARGB': return argb(args[0], args[1], args[2], args[3]);
    case 'ARGBF': return argb(...args.map((x) => Math.round(x * 255)));
    default: return NONE;
  }
}

/** A color as Enforce's ARGB() builds it: a signed 32-bit int. */
const argb = (a, r, g, b) => ((a & 255) << 24) | ((r & 255) << 16) | ((g & 255) << 8) | (b & 255);

function mathCall(name, args) {
  const f = { Min: Math.min, Max: Math.max, AbsFloat: Math.abs, AbsInt: Math.abs, Round: Math.round, Floor: Math.floor, Ceil: Math.ceil, Pow: Math.pow, Sqrt: Math.sqrt }[name];
  if (!f) throw new Unresolved(`Math.${name}`);
  return f(...args);
}

function arrayCall(a, name, args) {
  switch (name) {
    case 'Insert': a.push(args[0]); return a.length - 1;
    case 'InsertAt': a.splice(args[1], 0, args[0]); return undefined;
    case 'InsertAll': case 'Copy': if (name === 'Copy') a.length = 0; a.push(...(args[0] ?? [])); return a.length;
    case 'Clear': a.length = 0; return undefined;
    case 'Count': return a.length;
    case 'Get': return a[args[0]];
    case 'Set': a[args[0]] = args[1]; return undefined;
    case 'Find': return a.indexOf(args[0]);
    case 'Remove': case 'RemoveOrdered': a.splice(args[0], 1); return undefined;
    case 'Resize': a.length = args[0]; return undefined;
    default: throw new Unresolved(`array.${name}`);
  }
}

function mapCall(m, name, args) {
  switch (name) {
    case 'Insert': case 'Set': m.set(args[0], args[1]); return true;
    case 'Clear': m.clear(); return undefined;
    case 'Count': return m.size;
    case 'Get': return m.has(args[0]) ? m.get(args[0]) : 0; // a missing key reads as the type's zero (here: ints)
    case 'Contains': return m.has(args[0]);
    case 'Remove': m.delete(args[0]); return undefined;
    case 'Copy': m.clear(); for (const [k, v] of args[0]) m.set(k, v); return undefined;
    default: throw new Unresolved(`map.${name}`);
  }
}

function stringCall(s, name, args) {
  switch (name) {
    case 'ToVector': return s.trim().split(/[\s,]+/).map(Number);
    case 'ToInt': return parseInt(s, 10) || 0;
    case 'ToFloat': return parseFloat(s) || 0;
    case 'ToLower': return s.toLowerCase();
    case 'ToUpper': return s.toUpperCase();
    case 'Length': return s.length;
    case 'Format': throw new Unresolved('Format');
    default: void args; throw new Unresolved(`string.${name}`);
  }
}
