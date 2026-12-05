import { describe, expect, it } from 'vitest';
import type { ModField, ModSettings } from '../../../../../src/shared/types';
import { changesOf, draftOf, newRow, rebased, searched, withValue } from './draft';

const table: Extract<ModField, { kind: 'table' }> = {
  file: 'a',
  path: ['Rows'],
  label: 'Rows',
  kind: 'table',
  columns: [
    { path: ['Name'], label: 'Name', kind: 'text' },
    { path: ['At', 0], label: 'X', kind: 'number', min: 1 },
  ],
};

const SETTINGS: ModSettings = {
  files: [
    { id: 'a', path: 'profiles/A.json', state: 'ok', revision: '1', data: { On: 1, Nested: { Name: 'x' }, Rows: [{ Name: 'r', At: [1, 2] }] } },
    { id: 'b', path: 'profiles/B.json', state: 'missing' },
  ],
  pages: [
    {
      id: 'main',
      title: 'Main',
      files: ['a'],
      sections: [
        {
          title: 'General',
          file: 'a',
          fields: [
            { file: 'a', path: ['On'], label: 'Enabled', kind: 'switch', help: 'Turns it on.' },
            { file: 'a', path: ['Nested'], label: 'Nested', kind: 'object', fields: [{ path: ['Name'], label: 'Name', kind: 'text' }] },
            table,
          ],
        },
      ],
    },
  ],
};

describe('the draft of mod settings', () => {
  it('holds the files that could be read', () => {
    expect(Object.keys(draftOf(SETTINGS))).toEqual(['a']);
  });

  it('names a change by its file and path, an object by its fields, a table as a whole', () => {
    let draft = draftOf(SETTINGS);
    expect(changesOf(SETTINGS, draft)).toEqual([]);
    draft = withValue(draft, 'a', ['Nested', 'Name'], 'y');
    draft = withValue(draft, 'a', ['Rows', 0, 'At', 0], 5);
    expect(changesOf(SETTINGS, draft)).toEqual([
      { file: 'a', path: ['Nested', 'Name'], value: 'y' },
      { file: 'a', path: ['Rows'], value: [{ Name: 'r', At: [5, 2] }] },
    ]);
    // The settings it is based on stay as they were.
    expect(SETTINGS.files[0]!.data).toMatchObject({ Nested: { Name: 'x' } });
    // Back to the value of the file: no change.
    expect(changesOf(SETTINGS, withValue(draft, 'a', ['Rows', 0, 'At', 0], 1))).toHaveLength(1);
  });

  it('carries changes over to settings read anew, those whose field is still there', () => {
    const fresh: ModSettings = { ...SETTINGS, files: [{ ...SETTINGS.files[0]!, revision: '2', data: { On: 0, Nested: { Name: 'z' }, Rows: [] } }] };
    const draft = rebased(fresh, [
      { file: 'a', path: ['On'], value: 1 },
      { file: 'a', path: ['Gone'], value: 1 },
    ]);
    expect(draft).toEqual({ a: { On: 1, Nested: { Name: 'z' }, Rows: [] } });
  });

  it('finds fields by label, key, help and column, across pages', () => {
    expect(searched(SETTINGS.pages, '')).toEqual([]);
    expect(searched(SETTINGS.pages, 'turns')[0]).toMatchObject({ title: 'Main › General', fields: [{ label: 'Enabled' }] });
    expect(searched(SETTINGS.pages, 'x')[0]!.fields.map((field) => field.label)).toEqual(['Rows']);
    expect(searched(SETTINGS.pages, 'GENERAL')[0]!.fields).toHaveLength(3);
  });

  it('adds a row from the template, else as a copy of the last, else from the columns', () => {
    expect(newRow({ ...table, template: { Name: '', At: [1, 1] } }, [])).toEqual({ Name: '', At: [1, 1] });
    const last = { Name: 'r', At: [3, 4] };
    const copy = newRow(table, [last]);
    expect(copy).toEqual(last);
    expect(copy).not.toBe(last);
    expect(newRow(table, [])).toEqual({ Name: '', At: [1] });
  });
});
