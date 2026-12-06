// Changing values of a JSON file that a mod writes, without writing the rest anew: every other byte
// stays as the mod wrote it (`75.0`, its indentation and line endings, no newline at the end). A
// changed object or array is changed where it differs; what is written anew follows the file's layout.
import { isObject, sameValue, valueAt } from '../shared/modSettings.js';
import type { ModPath } from '../shared/types.js';

const BOM = '﻿';
const WHITESPACE = new Set([' ', '\t', '\r', '\n']);

/** The parsed JSON of a file's text, which may start with a byte order mark. Throws when it is no JSON. */
export const parseJson = (text: string): unknown => JSON.parse(text.startsWith(BOM) ? text.slice(1) : text);

/** The object of a JSON file; throws when the text is not a JSON object. */
export function parseObject(text: string): Record<string, unknown> {
  const value = parseJson(text);
  if (!isObject(value)) throw new Error('not a JSON object');
  return value;
}

/** Where a value lies in the text, and its parts. */
interface Node {
  start: number;
  end: number;
  /** An object's members in the order of the text; of a key given twice, the last counts, as JSON.parse reads it */
  members?: { key: string; node: Node }[];
  items?: Node[];
}

/** The tree of a JSON text with where each value lies. Expects valid JSON. */
function parseTree(text: string): Node {
  let index = text.startsWith(BOM) ? 1 : 0;
  const skip = () => {
    while (WHITESPACE.has(text[index]!)) index++;
  };
  const stringEnd = (start: number) => {
    let at = start + 1;
    while (text[at] !== '"') at += text[at] === '\\' ? 2 : 1;
    return at + 1;
  };
  const value = (): Node => {
    skip();
    const start = index;
    const first = text[index];
    if (first === '{' || first === '[') {
      const object = first === '{';
      const members: { key: string; node: Node }[] = [];
      const items: Node[] = [];
      index++;
      skip();
      while (text[index] !== (object ? '}' : ']')) {
        if (object) {
          const keyEnd = stringEnd(index);
          const key = JSON.parse(text.slice(index, keyEnd)) as string;
          index = keyEnd;
          skip();
          index++; // the colon
          members.push({ key, node: value() });
        } else items.push(value());
        skip();
        if (text[index] === ',') index++;
        skip();
      }
      index++;
      return object ? { start, end: index, members } : { start, end: index, items };
    }
    if (first === '"') index = stringEnd(index);
    else while (index < text.length && !WHITESPACE.has(text[index]!) && !',}]'.includes(text[index]!)) index++;
    return { start, end: index };
  };
  return value();
}

/** The node of a member: the last one of its key. */
const memberOf = (node: Node, key: string) => node.members?.findLast((member) => member.key === key)?.node;

function nodeAt(root: Node, path: ModPath): Node | undefined {
  let node: Node | undefined = root;
  for (const key of path) node = typeof key === 'number' ? node?.items?.[key] : node && memberOf(node, key);
  return node;
}

/** How the file is laid out, for what is written anew. */
interface Layout {
  /** Empty for a file on one line */
  newline: string;
  /** One step of indentation */
  step: string;
  colon: string;
}

function layoutOf(text: string): Layout {
  if (!text.includes('\n')) return { newline: '', step: '', colon: /"\s*: /.test(text) ? ': ' : ':' };
  return {
    newline: text.includes('\r\n') ? '\r\n' : '\n',
    step: /\n([ \t]+)\S/.exec(text)?.[1] ?? '    ',
    colon: /"\s*:[ \t]/.test(text) ? ': ' : ':',
  };
}

/** The paths below a value, array indexes as `*`, where the file writes a whole number with a decimal point (`75.0`). */
function decimalPaths(text: string, node: Node, path = '', found = new Set<string>()): Set<string> {
  if (node.members) for (const { key, node: inner } of node.members) decimalPaths(text, inner, `${path}/${key}`, found);
  else if (node.items) for (const inner of node.items) decimalPaths(text, inner, `${path}/*`, found);
  else if (/^-?\d+\.0+$/.test(text.slice(node.start, node.end))) found.add(path);
  return found;
}

/** A whole number as `75.0` where the file writes one so, else as JSON. */
const numberText = (value: number, decimal: boolean) => (decimal && Number.isInteger(value) ? value.toFixed(1) : JSON.stringify(value));

/** A value written anew in the file's layout, `indent` being the indentation of the line it starts on. */
function format(value: unknown, indent: string, layout: Layout, decimals: Set<string>, path = ''): string {
  if (typeof value === 'number') return numberText(value, decimals.has(path));
  if (!Array.isArray(value) && !isObject(value)) return JSON.stringify(value);
  const inner = indent + layout.step;
  const parts = Array.isArray(value)
    ? value.map((item) => format(item, inner, layout, decimals, `${path}/*`))
    : Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}${layout.colon}${format(item, inner, layout, decimals, `${path}/${key}`)}`);
  const [open, close] = Array.isArray(value) ? ['[', ']'] : ['{', '}'];
  if (parts.length === 0) return open + close;
  const { newline } = layout;
  return `${open}${newline}${parts.map((part) => inner + part).join(`,${newline}`)}${newline}${indent}${close}`;
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

/** The edits that turn `old`, written at `node`, into `value`: only where they differ, keeping every other byte. */
function editsOf(text: string, layout: Layout, node: Node, old: unknown, value: unknown, edits: Edit[]): void {
  if (sameValue(old, value)) return;
  if (Array.isArray(old) && Array.isArray(value) && old.length === value.length) {
    value.forEach((item, index) => editsOf(text, layout, node.items![index]!, old[index], item, edits));
    return;
  }
  if (isObject(old) && isObject(value) && sameValue(Object.keys(old).sort(), Object.keys(value).sort())) {
    for (const key of Object.keys(value)) editsOf(text, layout, memberOf(node, key)!, old[key], value[key], edits);
    return;
  }
  const lineStart = text.lastIndexOf('\n', node.start) + 1;
  const indent = layout.newline ? /^[ \t]*/.exec(text.slice(lineStart))![0] : '';
  edits.push({ start: node.start, end: node.end, text: format(value, indent, layout, decimalPaths(text, node)) });
}

/**
 * The text of a JSON file with the values at the given paths changed, every other byte as it was.
 * Throws when the text is no JSON or lacks a path: only values the mod wrote itself are changed,
 * never added. The paths must not lie inside one another.
 */
export function withChanges(text: string, changes: { path: ModPath; value: unknown }[]): string {
  const parsed = parseJson(text);
  const tree = parseTree(text);
  const layout = layoutOf(text);
  const edits: Edit[] = [];
  for (const { path, value } of changes) {
    const node = nodeAt(tree, path);
    if (!node) throw new Error(`${path.join('.')} is not in the file`);
    editsOf(text, layout, node, valueAt(parsed, path), value, edits);
  }
  // From the end, so the positions of the earlier values stay right.
  return edits.sort((a, b) => b.start - a.start).reduce((result, { start, end, text: replacement }) => result.slice(0, start) + replacement + result.slice(end), text);
}
