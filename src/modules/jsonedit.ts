// Changing single values of a JSON file that a mod writes, without writing the rest anew: every
// other byte stays as the mod wrote it (`75.0`, its indentation, no newline at the end).

/** A value a mod module changes: a number (also a 0/1 switch) or a list of strings. */
export type JsonValue = number | string[];

const BOM = '﻿';
const WHITESPACE = new Set([' ', '\t', '\r', '\n']);

/** The object of a JSON file; throws when the text is not a JSON object. */
export function parseObject(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text.startsWith(BOM) ? text.slice(1) : text);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('not a JSON object');
  return value as Record<string, unknown>;
}

/** The index after the string that starts at `start` (its opening quote). */
function stringEnd(text: string, start: number): number {
  let index = start + 1;
  while (text[index] !== '"') index += text[index] === '\\' ? 2 : 1;
  return index + 1;
}

/** The index after the value that starts at `start`. */
function valueEnd(text: string, start: number): number {
  const first = text[start];
  if (first === '"') return stringEnd(text, start);
  if (first === '{' || first === '[') {
    let depth = 0;
    let index = start;
    do {
      const char = text[index]!;
      if (char === '"') {
        index = stringEnd(text, index);
        continue;
      }
      if (char === '{' || char === '[') depth++;
      if (char === '}' || char === ']') depth--;
      index++;
    } while (depth > 0);
    return index;
  }
  let index = start;
  while (index < text.length && !WHITESPACE.has(text[index]!) && !',}]'.includes(text[index]!)) index++;
  return index;
}

/** Where the value of each key of the top-level object lies; of a key given twice, the last, as JSON.parse reads it. Expects valid JSON. */
function valueSpans(text: string): Map<string, { start: number; end: number }> {
  const spans = new Map<string, { start: number; end: number }>();
  let index = text.indexOf('{') + 1;
  const skipWhitespace = () => {
    while (WHITESPACE.has(text[index]!)) index++;
  };
  for (;;) {
    skipWhitespace();
    if (text[index] === '}') return spans;
    const keyEnd = stringEnd(text, index);
    const key = JSON.parse(text.slice(index, keyEnd)) as string;
    index = keyEnd;
    skipWhitespace();
    index++; // the colon
    skipWhitespace();
    const end = valueEnd(text, index);
    spans.set(key, { start: index, end });
    index = end;
    skipWhitespace();
    if (text[index] === ',') index++;
  }
}

/** A number as the mod wrote the one it replaces: a whole number keeps a decimal point that was there (`75.0`). */
function numberText(value: number, old: string): string {
  return Number.isInteger(value) && old.includes('.') ? value.toFixed(1) : String(value);
}

/** A list of strings in the layout of the file: one item a line, indented one step deeper than its key. */
function listText(items: string[], text: string, start: number): string {
  if (items.length === 0) return '[]';
  const lineStart = text.lastIndexOf('\n', start) + 1;
  const indent = /^[ \t]*/.exec(text.slice(lineStart))![0];
  // A file on one line gets the list on one line.
  if (indent === '') return JSON.stringify(items);
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  // The key is on the top level: its indentation is one step.
  return `[${newline}${items.map((item) => `${indent}${indent}${JSON.stringify(item)}`).join(`,${newline}`)}${newline}${indent}]`;
}

/**
 * The text of a JSON object with the given top-level keys set to new values, every other byte as it
 * was. Throws when the text is not a JSON object or lacks one of the keys: only values the mod
 * wrote itself are changed, never added.
 */
export function withValues(text: string, values: Record<string, JsonValue>): string {
  const object = parseObject(text);
  const missing = Object.keys(values).find((key) => !Object.hasOwn(object, key));
  if (missing !== undefined) throw new Error(`"${missing}" is not in the file`);
  const spans = valueSpans(text);
  // From the end, so the positions of the earlier values stay right.
  const edits = Object.entries(values)
    .map(([key, value]) => ({ ...spans.get(key)!, value }))
    .sort((a, b) => b.start - a.start);
  let result = text;
  for (const { start, end, value } of edits) {
    const replacement = Array.isArray(value) ? listText(value, text, start) : numberText(value, text.slice(start, end));
    result = result.slice(0, start) + replacement + result.slice(end);
  }
  return result;
}
