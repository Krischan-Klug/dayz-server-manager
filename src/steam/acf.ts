// Valve's text KeyValues format, used by SteamCMD's .acf manifests and its app_info_print output:
// quoted keys, each followed by a quoted value or a `{ ... }` block.

export interface KeyValues {
  [key: string]: string | KeyValues;
}

type Token = { kind: 'text'; value: string } | { kind: 'open' } | { kind: 'close' };

const ESCAPES: Record<string, string> = { n: '\n', t: '\t' };

function* tokens(text: string, start: number): Generator<Token, void> {
  let i = start;
  while (i < text.length) {
    const char = text[i]!;
    if (/\s/.test(char)) {
      i++;
    } else if (text.startsWith('//', i)) {
      const end = text.indexOf('\n', i);
      i = end < 0 ? text.length : end;
    } else if (char === '{' || char === '}') {
      i++;
      yield { kind: char === '{' ? 'open' : 'close' };
    } else if (char === '"') {
      let value = '';
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === '\\' && i + 1 < text.length) value += ESCAPES[text[++i]!] ?? text[i];
        else value += text[i];
      }
      if (i >= text.length) throw new Error('KeyValues: unterminated string');
      i++;
      yield { kind: 'text', value };
    } else {
      // Unquoted token, which Valve's parser accepts as well.
      const end = text.slice(i).search(/[\s{}"]/);
      const value = end < 0 ? text.slice(i) : text.slice(i, i + end);
      i += value.length;
      yield { kind: 'text', value };
    }
  }
}

function parseBlock(next: () => Token | undefined, nested: boolean): KeyValues {
  const result: KeyValues = {};
  for (;;) {
    const key = next();
    if (!key) {
      if (nested) throw new Error('KeyValues: missing }');
      return result;
    }
    if (key.kind === 'close') {
      if (!nested) throw new Error('KeyValues: unexpected }');
      return result;
    }
    if (key.kind === 'open') throw new Error('KeyValues: expected a key');
    const value = next();
    if (!value || value.kind === 'close') throw new Error(`KeyValues: missing value for "${key.value}"`);
    result[key.value] = value.kind === 'open' ? parseBlock(next, true) : value.value;
  }
}

const reader = (text: string, start: number) => {
  const iterator = tokens(text, start);
  return () => iterator.next().value ?? undefined;
};

/** Parses a whole KeyValues document. */
export function parseKeyValues(text: string): KeyValues {
  return parseBlock(reader(text, 0), false);
}

/** Parses the block of the first `"key" { ... }` in text that may contain anything else around it. */
export function readBlock(text: string, key: string): KeyValues | null {
  const match = new RegExp(`"${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s*\\{`).exec(text);
  if (!match) return null;
  return parseBlock(reader(text, match.index + match[0].length), true);
}

/** The value at a path of keys, compared case-insensitively as Valve does. */
export function lookup(node: KeyValues | string | undefined, ...path: string[]): KeyValues | string | undefined {
  for (const key of path) {
    if (typeof node !== 'object') return undefined;
    const match = Object.keys(node).find((candidate) => candidate.toLowerCase() === key.toLowerCase());
    node = match === undefined ? undefined : node[match];
  }
  return node;
}
