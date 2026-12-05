// Reading the settings of a mod module, the same in the manager and the UI: values by their path in
// a file, the fields a save names, whether a field's condition holds, and colours.

import type { ModColorFormat, ModCondition, ModField, ModPath, ModSettingsPage } from './types.js';

/** A plain JSON object, not an array or null. */
export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The value at `path`, undefined when there is none. */
export function valueAt(root: unknown, path: ModPath): unknown {
  let value = root;
  for (const key of path) {
    if (typeof key === 'number' ? !Array.isArray(value) : !isObject(value)) return undefined;
    if (!Object.hasOwn(value as object, key)) return undefined;
    value = (value as Record<string | number, unknown>)[key];
  }
  return value;
}

/** A copy of `root` with `value` at `path`; containers along the path are copied, the rest shared. Creates what is missing. */
export function withValueAt(root: unknown, path: ModPath, value: unknown): unknown {
  if (path.length === 0) return value;
  const [key, ...rest] = path as [string | number, ...ModPath];
  if (typeof key === 'number') {
    const copy = Array.isArray(root) ? [...(root as unknown[])] : [];
    copy[key] = withValueAt(copy[key], rest, value);
    return copy;
  }
  const copy = isObject(root) ? { ...root } : {};
  copy[key] = withValueAt(copy[key], rest, value);
  return copy;
}

/** Whether two JSON values are equal; the order of an object's keys does not count. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, index) => sameValue(item, b[index]));
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameValue(a[key], b[key]));
  }
  return false;
}

/** Whether `prefix` is the start of `path` or all of it. */
export const startsWith = (path: ModPath, prefix: ModPath) => prefix.length <= path.length && prefix.every((key, index) => path[index] === key);

/** The key a field is known by in a save: its file and its path. */
export const settingKey = (file: string, path: ModPath) => `${file}:${JSON.stringify(path)}`;

/** A field a save names, with its file and its path from the root of the file. */
export interface SettingLeaf {
  key: string;
  file: string;
  path: ModPath;
  field: ModField;
}

/**
 * The fields of read pages that hold a value of their own: every field but an object's, whose
 * fields are taken one by one. Each has its file, as the manager sends the pages.
 */
export function settingLeaves(pages: ModSettingsPage[]): SettingLeaf[] {
  const leaves: SettingLeaf[] = [];
  const add = (field: ModField, file: string, base: ModPath) => {
    const path = [...base, ...field.path];
    if (field.kind === 'object') for (const inner of field.fields) add(inner, file, path);
    else leaves.push({ key: settingKey(file, path), file, path, field });
  };
  for (const page of pages) for (const section of page.sections) for (const field of section.fields) add(field, field.file ?? section.file ?? '', []);
  return leaves;
}

/** A switch's `true` and `1` are the same to a condition. */
const asCompared = (value: unknown) => (typeof value === 'boolean' ? Number(value) : value);

/** Whether a field's condition holds for the files' values by id; a field without one is always active. */
export function conditionHolds(when: ModCondition | undefined, file: string, data: Record<string, unknown>): boolean {
  if (!when) return true;
  const value = asCompared(valueAt(data[when.file ?? file], when.path));
  return when.equals.some((expected) => asCompared(expected) === value);
}

/** A hex colour of six or eight digits. */
export const COLOR = /^[0-9a-f]{6}(?:[0-9a-f]{2})?$/i;

/** Whether a value is a colour in the given form. */
export const isColor = (value: unknown, format: ModColorFormat) =>
  format === 'argb-int' ? Number.isInteger(value) && (value as number) >= -(2 ** 31) && (value as number) < 2 ** 32 : typeof value === 'string' && COLOR.test(value);

/** The colour of a value as `#rrggbb` and its opacity (0–255); null when it is no colour. */
export function colorParts(value: unknown, format: ModColorFormat): { rgb: string; alpha: number } | null {
  if (!isColor(value, format)) return null;
  if (format === 'argb-int') {
    const argb = (value as number) >>> 0;
    return { rgb: `#${(argb & 0xffffff).toString(16).padStart(6, '0')}`, alpha: argb >>> 24 };
  }
  const hex = value as string;
  if (hex.length === 6) return { rgb: `#${hex.toLowerCase()}`, alpha: 255 };
  const [rgb, alpha] = format === 'rgba' ? [hex.slice(0, 6), hex.slice(6)] : [hex.slice(2), hex.slice(0, 2)];
  return { rgb: `#${rgb.toLowerCase()}`, alpha: parseInt(alpha, 16) };
}

/** Whether a colour value carries an opacity: a hex string of six digits has none. */
export const hasAlpha = (value: unknown) => typeof value !== 'string' || value.length === 8;

/** A colour from `#rrggbb` and an opacity, in the form (and a hex string's letter case) of the value it replaces. */
export function colorValue(rgb: string, alpha: number, format: ModColorFormat, old: unknown): string | number {
  const opacity = Math.max(0, Math.min(255, Math.round(alpha)));
  if (format === 'argb-int') return ((opacity << 24) | parseInt(rgb.slice(1), 16)) | 0;
  const text = typeof old === 'string' ? old : '';
  const alphaHex = opacity.toString(16).padStart(2, '0');
  const digits = text.length === 6 ? rgb.slice(1) : format === 'rgba' ? rgb.slice(1) + alphaHex : alphaHex + rgb.slice(1);
  return text === text.toLowerCase() && text !== text.toUpperCase() ? digits.toLowerCase() : digits.toUpperCase();
}
