// The settings of a mod module as edited: the files' values with the changes typed so far, what a
// save sends, the changes carried over to files that changed meanwhile, and the search.
import { isObject, sameValue, settingKey, settingLeaves, valueAt, withValueAt } from '../../../../../src/shared/modSettings';
import type { ModField, ModPath, ModSettings, ModSettingsChange, ModSettingsPage, ModSettingsSection } from '../../../../../src/shared/types';

/** The values of the files that could be read, by file id, with the changes typed so far. */
export type Draft = Record<string, unknown>;

export const draftOf = (settings: ModSettings): Draft => Object.fromEntries(settings.files.flatMap((file) => (file.state === 'ok' ? [[file.id, file.data]] : [])));

/** The draft with a new value at a path of a file. */
export const withValue = (draft: Draft, file: string, path: ModPath, value: unknown): Draft => ({ ...draft, [file]: withValueAt(draft[file], path, value) });

/** The changes of the draft against the settings it is based on, as a save sends them. */
export function changesOf(settings: ModSettings, draft: Draft): ModSettingsChange[] {
  const saved = draftOf(settings);
  return settingLeaves(settings.pages).flatMap(({ file, path }) => {
    const value = valueAt(draft[file], path);
    return sameValue(value, valueAt(saved[file], path)) ? [] : [{ file, path, value }];
  });
}

/** Changes made on other values, put onto settings read anew: those whose field is still there. */
export function rebased(settings: ModSettings, changes: ModSettingsChange[]): Draft {
  const known = new Set(settingLeaves(settings.pages).map((leaf) => leaf.key));
  return changes.filter((change) => known.has(settingKey(change.file, change.path))).reduce((draft, { file, path, value }) => withValue(draft, file, path, value), draftOf(settings));
}

/** Whether a field, or one inside it, is found by a search, by its label, its keys and its help. */
export function found(field: ModField, query: string): boolean {
  const text = [field.label, ...field.path.map(String), field.help ?? ''].join(' ').toLowerCase();
  if (text.includes(query)) return true;
  if (field.kind === 'object') return field.fields.some((inner) => found(inner, query));
  if (field.kind === 'table') return field.columns.some((column) => found(column, query));
  return false;
}

/** The sections of all pages with the fields a search finds, each titled with its page; empty without a search. */
export function searched(pages: ModSettingsPage[], query: string): ModSettingsSection[] {
  const words = query.trim().toLowerCase();
  if (!words) return [];
  return pages.flatMap((page) =>
    page.sections.flatMap((section) => {
      const fields = section.fields.filter((field) => found(field, words) || section.title.toLowerCase().includes(words));
      return fields.length > 0 ? [{ ...section, title: `${page.title} › ${section.title}`, fields }] : [];
    }),
  );
}

/** A new row of a table: its template, else a copy of the last row, else the columns' values empty. */
export function newRow(field: Extract<ModField, { kind: 'table' }>, rows: unknown[]): unknown {
  if (field.template) return structuredClone(field.template);
  const last = rows.at(-1);
  if (isObject(last)) return structuredClone(last);
  return field.columns.reduce<unknown>((row, column) => withValueAt(row, column.path, emptyOf(column)), {});
}

/** An empty value of a field's kind. */
function emptyOf(field: ModField): unknown {
  switch (field.kind) {
    case 'switch':
      return 0;
    case 'number':
      return field.min ?? 0;
    case 'select':
      return field.options[0]?.value ?? '';
    case 'color':
      return field.format === 'argb-int' ? -1 : 'FFFFFFFF';
    case 'vector':
      return [0, 0, 0];
    case 'list':
    case 'table':
      return [];
    case 'object':
      return {};
    default:
      return '';
  }
}
