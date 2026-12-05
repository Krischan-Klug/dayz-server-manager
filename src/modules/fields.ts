// The fields of a mod's settings file against the values it holds: which declared fields the file
// has, fields for every value no declaration describes (typed by the value), and the check of a new
// value. So every value of a declared file is reachable, also after a mod update added one.
import { isColor, isObject, startsWith, valueAt } from '../shared/modSettings.js';
import type { ModField, ModPath } from '../shared/types.js';

/** The longest text and list a save may set */
const MAX_TEXT = 10_000;
const MAX_ITEMS = 10_000;

const isScalar = (value: unknown) => ['string', 'number', 'boolean'].includes(typeof value);
const isVector = (value: unknown) => Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === 'number' && Number.isFinite(item));

/** The JSON type of a value. */
const typeOf = (value: unknown) => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value);

/** Whether a value of the file has the form the field edits. */
export function fits(field: ModField, value: unknown): boolean {
  switch (field.kind) {
    case 'switch':
      return typeof value === 'boolean' || value === 0 || value === 1;
    case 'number':
      return typeof value === 'number';
    case 'text':
      return typeof value === 'string';
    case 'select':
      return isScalar(value);
    case 'vector':
      return isVector(value);
    case 'color':
      return isColor(value, field.format);
    case 'list':
      return Array.isArray(value) && value.every((item) => typeof item === field.items);
    case 'object':
      return isObject(value);
    case 'table':
      return Array.isArray(value) && value.every(isObject);
    case 'json':
      return value !== undefined;
  }
}

/** Whether every value of a row is a scalar or null, so the rows make a table. */
const flat = (row: unknown) => isObject(row) && Object.values(row).every((value) => value === null || isScalar(value));

/** A field for a value no declaration describes, typed by the value. */
export function describe(path: ModPath, value: unknown, label: string): ModField {
  const base = { path, label, undescribed: true };
  if (typeof value === 'boolean') return { ...base, kind: 'switch' };
  if (typeof value === 'number') return { ...base, kind: 'number' };
  if (typeof value === 'string') return { ...base, kind: 'text' };
  if (Array.isArray(value) && value.length > 0) {
    if (value.every((item) => typeof item === 'string')) return { ...base, kind: 'list', items: 'string' };
    if (value.every((item) => typeof item === 'number')) return { ...base, kind: 'list', items: 'number' };
    if (value.every(flat)) return { ...base, kind: 'table', columns: extraColumns([], value as Record<string, unknown>[]) };
  }
  if (isObject(value) && Object.keys(value).length > 0) {
    return { ...base, kind: 'object', fields: Object.entries(value).map(([key, inner]) => describe([key], inner, key)) };
  }
  return { ...base, kind: 'json' };
}

/**
 * The paths inside an object or array that no declared path reaches: a declared path covers its value
 * and all inside it; a value some declared path lies inside is gone through key by key.
 */
export function uncovered(declared: ModPath[], value: unknown): ModPath[] {
  const walk = (inner: unknown, at: ModPath): ModPath[] => {
    if (declared.some((path) => startsWith(at, path))) return [];
    if (!declared.some((path) => path.length > at.length && startsWith(path, at))) return [at];
    return children(inner, at);
  };
  const children = (inner: unknown, at: ModPath): ModPath[] => {
    if (Array.isArray(inner)) return inner.flatMap((item, index) => walk(item, [...at, index]));
    if (isObject(inner)) return Object.entries(inner).flatMap(([key, item]) => walk(item, [...at, key]));
    return [at];
  };
  return children(value, []);
}

/** Columns for the values of rows no declared column reaches; one that differs in type between rows is edited as JSON. */
function extraColumns(columns: ModField[], rows: Record<string, unknown>[]): ModField[] {
  const found = new Map<string, ModPath>();
  for (const row of rows) for (const path of uncovered(columns.map((column) => column.path), row)) found.set(JSON.stringify(path), path);
  return [...found.values()].map((path) => {
    const values = rows.map((row) => valueAt(row, path)).filter((value) => value !== undefined);
    const label = path.join(' › ');
    const scalar = values.every(isScalar) && new Set(values.map(typeOf)).size === 1;
    return scalar ? describe(path, values[0], label) : { path, label, kind: 'json', undescribed: true };
  });
}

/**
 * A declared field against the value at its place: null when the file lacks it; a described field in
 * its place when the value has another form; an object's fields and a table's columns completed by
 * what the declaration does not describe.
 */
export function present(field: ModField, value: unknown): ModField | null {
  if (value === undefined) return null;
  if (!fits(field, value)) return { ...describe(field.path, value, field.label), file: field.file, help: 'The file holds this in another form than the manager knows.' };
  // An object the mod wrote empty, as Expansion does for an unset reference: as JSON, to fill in.
  if (field.kind === 'object' && Object.keys(value as object).length === 0) return { path: field.path, file: field.file, label: field.label, help: field.help, when: field.when, kind: 'json' };
  if (field.kind === 'object') {
    const object = value as Record<string, unknown>;
    const fields = field.fields.flatMap((inner) => present(inner, valueAt(object, inner.path)) ?? []);
    const extra = uncovered(
      field.fields.map((inner) => inner.path),
      object,
    ).map((path) => describe(path, valueAt(object, path), path.join(' › ')));
    return { ...field, fields: [...fields, ...extra] };
  }
  if (field.kind === 'table') {
    const rows = value as Record<string, unknown>[];
    const columns = field.columns.filter((column) => rows.length === 0 || rows.some((row) => valueAt(row, column.path) !== undefined));
    return { ...field, columns: [...columns, ...extraColumns(field.columns, rows)] };
  }
  return field;
}

/** What is wrong with a new value of a field, `old` being the value it replaces (or, in a table, a value of its column); undefined when it is fine. */
export function problemOf(field: ModField, value: unknown, old: unknown): string | undefined {
  switch (field.kind) {
    case 'switch':
      if (typeof old === 'boolean' ? typeof value !== 'boolean' : value !== 0 && value !== 1) return typeof old === 'boolean' ? 'true or false' : '0 or 1';
      return undefined;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return 'A number';
      if (field.step !== undefined && Number.isInteger(field.step) && !Number.isInteger(value)) return 'A whole number';
      if (field.min !== undefined && value < field.min) return `At least ${field.min}`;
      if (field.max !== undefined && value > field.max) return `At most ${field.max}`;
      return undefined;
    case 'text':
      if (typeof value !== 'string') return 'A text';
      return value.length > (field.maxLength ?? MAX_TEXT) ? `At most ${field.maxLength ?? MAX_TEXT} characters` : undefined;
    case 'select':
      return field.options.some((option) => option.value === value) || (value === old && old !== undefined) ? undefined : 'Not one of the choices';
    case 'vector':
      return isVector(value) ? undefined : 'Three numbers';
    case 'color':
      if (!isColor(value, field.format)) return field.format === 'argb-int' ? 'An ARGB colour number' : 'A hex colour';
      return typeof old === 'string' && old.length !== (value as string).length ? 'A hex colour like the one before' : undefined;
    case 'list':
      if (!Array.isArray(value) || value.length > MAX_ITEMS) return `A list of at most ${MAX_ITEMS} items`;
      if (field.items === 'number') return value.every((item) => typeof item === 'number' && Number.isFinite(item)) ? undefined : 'Numbers only';
      return value.every((item) => typeof item === 'string' && item.length <= MAX_TEXT) ? undefined : 'Texts only';
    case 'object':
      return 'Set its fields one by one';
    case 'table':
      return tableProblem(field.columns, value, Array.isArray(old) ? old : []);
    case 'json':
      return typeOf(value) === typeOf(old) || old === undefined ? undefined : `JSON of the same type (${typeOf(old)})`;
  }
}

/** What is wrong with the rows of a table: each an object with a fitting value in every column. */
function tableProblem(columns: ModField[], value: unknown, old: unknown[]): string | undefined {
  if (!Array.isArray(value) || value.length > MAX_ITEMS) return `A list of at most ${MAX_ITEMS} rows`;
  for (const [index, row] of value.entries()) {
    if (!isObject(row)) return `Row ${index + 1} is no object`;
    for (const column of columns) {
      const cell = valueAt(row, column.path);
      if (cell === undefined) return `Row ${index + 1}: ${column.label} is missing`;
      const sample = old.map((oldRow) => valueAt(oldRow, column.path)).find((candidate) => candidate !== undefined);
      const problem = problemOf(column, cell, sample);
      if (problem) return `Row ${index + 1}, ${column.label}: ${problem}`;
    }
  }
  return undefined;
}
