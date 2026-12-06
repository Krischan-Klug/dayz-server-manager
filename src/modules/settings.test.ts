// The settings engine on files of its own: declared fields, completeness, conditions, checks and
// the changes a save makes. The routes around it are tested in modules.test.ts.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigFiles } from '../config/files.js';
import { conditionHolds, settingLeaves, valueAt } from '../shared/modSettings.js';
import type { ModField, ModSettings } from '../shared/types.js';
import { testFolder } from '../testing.js';
import { BBP_MODULE } from './bbp/bbp.js';
import { modSettings, plannedChanges, readSettings } from './settings.js';

const { at, put } = testFolder();
const MISSION = 'dayzOffline.test';
const files = () => new ConfigFiles(at(), () => MISSION);

/** As Expansion writes it: four spaces, `75.0`, no newline at the end */
const GENERAL = [
  '{',
  '    "m_Version": 3,',
  '    "Enabled": 1,',
  '    "Ratio": 75.0,',
  '    "Mode": 2,',
  '    "Color": "EB45EBFF",',
  '    "Nested": {',
  '        "Known": true,',
  '        "Unknown": "x"',
  '    },',
  '    "Words": [],',
  '    "Spots": [',
  '        {',
  '            "Name": "A",',
  '            "Weight": 1.0,',
  '            "Extra": 3',
  '        }',
  '    ],',
  '    "Later": 5,',
  '    "Odd": [1, "two"],',
  '    "Flags": {',
  '        "One": 1',
  '    }',
  '}',
].join('\n');

const BBP_SETTINGS = BBP_MODULE.settings!;

const SETTINGS = modSettings({
  files: { general: { path: 'expansion/settings/General.json', mission: true }, other: { path: 'profiles/Mod/Other.json' } },
  pages: [
    {
      id: 'main',
      title: 'Main',
      files: ['general'],
      sections: [
        {
          title: 'Basics',
          file: 'general',
          fields: [
            { path: ['Enabled'], label: 'Enabled', kind: 'switch' },
            { path: ['Ratio'], label: 'Ratio', kind: 'number', min: 0, max: 100, step: 0.5, when: { path: ['Enabled'], equals: [1], reason: 'Only when enabled' } },
            { path: ['Mode'], label: 'Mode', kind: 'select', options: [{ value: 1, label: 'One' }, { value: 2, label: 'Two' }] },
            { path: ['Color'], label: 'Colour', kind: 'color', format: 'rgba' },
            { path: ['Nested', 'Known'], label: 'Known', kind: 'switch' },
            { path: ['Words'], label: 'Words', kind: 'list', items: 'string' },
            { path: ['Spots'], label: 'Spots', kind: 'table', columns: [{ path: ['Name'], label: 'Name', kind: 'text' }, { path: ['Weight'], label: 'Weight', kind: 'number', min: 0 }] },
            { path: ['Missing'], label: 'Missing', kind: 'switch' },
            { path: ['Flags'], label: 'Flags', kind: 'switch' },
            { path: ['m_Version'], label: 'Version', kind: 'number', hidden: true },
          ],
        },
      ],
    },
    { id: 'more', title: 'More', sections: [{ title: 'Other file', file: 'other', fields: [{ path: ['Level'], label: 'Level', kind: 'number', step: 1, min: 0 }] }] },
  ],
});

const GENERAL_FILE = `mpmissions/${MISSION}/expansion/settings/General.json`;
const fieldsOf = (settings: ModSettings, page: string) => settings.pages.find((candidate) => candidate.id === page)!.sections.flatMap((section) => section.fields);
const byLabel = (fields: ModField[], label: string) => fields.find((field) => field.label === label);

function setUp(other = '{\n    "Level": 2,\n    "Name": "x"\n}\n') {
  put(GENERAL_FILE, GENERAL);
  put('profiles/Mod/Other.json', other);
  return readSettings(files(), MISSION, SETTINGS);
}

describe('mod settings', () => {
  it('reads files relative to the server folder and to the current mission', () => {
    const { files: read } = setUp();
    expect(read.map(({ id, path: where, state }) => ({ id, where, state }))).toEqual([
      { id: 'general', where: GENERAL_FILE, state: 'ok' },
      { id: 'other', where: 'profiles/Mod/Other.json', state: 'ok' },
    ]);
    expect(valueAt(read[0]!.data, ['Spots', 0, 'Weight'])).toBe(1);
  });

  it('shows the declared fields the file holds, each with its file, and leaves out keys it lacks', () => {
    const fields = fieldsOf(setUp(), 'main');
    expect(byLabel(fields, 'Missing')).toBeUndefined();
    expect(byLabel(fields, 'Ratio')).toMatchObject({ file: 'general', kind: 'number', when: { reason: 'Only when enabled' } });
    expect(byLabel(fields, 'Known')).toMatchObject({ file: 'general', path: ['Nested', 'Known'] });
  });

  it('shows every value no field describes, typed by the value, and a value of another form as such', () => {
    const fields = fieldsOf(setUp(), 'main');
    const other = fields.filter((field) => field.undescribed);
    expect(other.map(({ label, kind }) => [label, kind])).toEqual([
      // In another form than declared: an object, not a switch.
      ['Flags', 'object'],
      ['Nested › Unknown', 'text'],
      ['Later', 'number'],
      ['Odd', 'json'],
    ]);
    expect(byLabel(other, 'Flags')).toMatchObject({ fields: [{ path: ['One'], kind: 'number', undescribed: true }] });
    // A declared table gets columns for what its rows hold besides.
    expect(byLabel(fields, 'Spots')).toMatchObject({ columns: [{ label: 'Name' }, { label: 'Weight' }, { label: 'Extra', kind: 'number', undescribed: true }] });
  });

  it('puts the rest of a file no page shows whole on a page of its own', () => {
    const settings = setUp();
    expect(settings.pages.map((page) => [page.id, page.files])).toEqual([
      ['main', ['general']],
      ['more', ['other']],
      ['file-other', ['other']],
    ]);
    expect(fieldsOf(settings, 'file-other')).toMatchObject([{ path: ['Name'], kind: 'text', undescribed: true, file: 'other' }]);
  });

  it('says when a file is missing or no JSON, and shows its fields no more', () => {
    put('profiles/Mod/Other.json', '{ nope');
    const settings = readSettings(files(), MISSION, SETTINGS);
    expect(settings.files).toMatchObject([{ id: 'general', state: 'missing' }, { id: 'other', state: 'invalid', error: expect.any(String) }]);
    expect(settings.pages.map((page) => [page.id, page.sections.length])).toEqual([
      ['main', 0],
      ['more', 0],
      ['file-other', 0],
    ]);
  });

  it('types values by their form: lists, tables of flat rows, objects and JSON', () => {
    put(GENERAL_FILE, '{}');
    put('profiles/Mod/Other.json', JSON.stringify({ Level: 1, A: ['x'], B: [1, 2], C: [{ a: 1, b: 'y' }, { a: 2 }], D: [{ a: [1] }], E: {}, F: null, G: [], H: true }));
    const fields = fieldsOf(readSettings(files(), MISSION, SETTINGS), 'file-other');
    expect(fields.map(({ label, kind }) => [label, kind])).toEqual([
      ['A', 'list'],
      ['B', 'list'],
      ['C', 'table'],
      ['D', 'json'],
      ['E', 'json'],
      ['F', 'json'],
      ['G', 'json'],
      ['H', 'switch'],
    ]);
    expect(byLabel(fields, 'C')).toMatchObject({ columns: [{ label: 'a', kind: 'number' }, { label: 'b', kind: 'text' }] });
  });

  it('names every field a save can change, an object by its fields', () => {
    const keys = settingLeaves(setUp().pages).map((leaf) => `${leaf.file} ${leaf.path.join('.')}`);
    expect(keys).toContain('general Flags.One');
    expect(keys).toContain('general Nested.Unknown');
    expect(keys).not.toContain('general Flags');
  });

  it('holds a condition by the value of the files, 1 and true alike', () => {
    const when = { path: ['Enabled'], equals: [1], reason: 'x' };
    expect(conditionHolds(when, 'general', { general: { Enabled: true } })).toBe(true);
    expect(conditionHolds(when, 'general', { general: { Enabled: 0 } })).toBe(false);
    expect(conditionHolds({ ...when, file: 'other' }, 'general', { general: { Enabled: 1 }, other: {} })).toBe(false);
    expect(conditionHolds(undefined, 'general', {})).toBe(true);
  });

  it('checks each value by its field, or by its type when undescribed', () => {
    const { files: read } = setUp();
    const revisions = Object.fromEntries(read.map((file) => [file.id, file.revision!]));
    const save = (file: string, keyPath: (string | number)[], value: unknown) => () => plannedChanges(files(), MISSION, SETTINGS, { revisions, changes: [{ file, path: keyPath, value }] });
    const refused = (status: number, message: RegExp | string) => expect.objectContaining({ status, message: expect.stringMatching(message) });
    expect(save('general', ['Enabled'], 2)).toThrow(refused(400, 'Enabled: 0 or 1'));
    expect(save('general', ['Ratio'], 101)).toThrow(refused(400, 'At most 100'));
    expect(save('general', ['Mode'], 3)).toThrow(refused(400, 'Not one of the choices'));
    expect(save('general', ['Color'], 'EB45EB')).toThrow(refused(400, 'hex colour'));
    expect(save('general', ['Spots'], [{ Name: 'B' }])).toThrow(refused(400, 'Row 1: Weight is missing'));
    expect(save('general', ['Later'], 'five')).toThrow(refused(400, 'A number'));
    expect(save('general', ['Odd'], { a: 1 })).toThrow(refused(400, 'same type'));
    expect(save('general', ['m_Version'], 4)).toThrow(refused(400, 'Unknown setting'));
    expect(save('general', ['Flags'], {})).toThrow(refused(400, 'Unknown setting'));
    expect(save('general', ['Missing'], 1)).toThrow(refused(400, 'Unknown setting'));
    expect(save('other', ['Level'], 1.5)).toThrow(refused(400, 'A whole number'));
    // Inactive fields can be changed too; they are kept as they are otherwise.
    expect(save('general', ['Ratio'], 80.5)()).toEqual(new Map([['general', { path: GENERAL_FILE, changes: [{ path: ['Ratio'], value: 80.5 }] }]]));
    // A value equal to the file's changes nothing.
    expect(save('general', ['Odd'], [1, 'two'])().size).toBe(0);
  });

  it('refuses a save over a file that changed since it was loaded', () => {
    const { files: read } = setUp();
    const revisions = Object.fromEntries(read.map((file) => [file.id, file.revision!]));
    put(GENERAL_FILE, GENERAL.replace('"Mode": 2', '"Mode": 1'));
    expect(() => plannedChanges(files(), MISSION, SETTINGS, { revisions, changes: [{ file: 'general', path: ['Enabled'], value: 0 }] })).toThrow(
      expect.objectContaining({ status: 409, details: { stale: true, file: 'general' } }),
    );
  });

  it('refuses declarations a save could not name for sure', () => {
    const page = (fields: ModField[]) => ({ id: 'p', title: 'P', sections: [{ title: 'S', file: 'f', fields }] });
    const files = { f: { path: 'profiles/f.json' } };
    expect(() => modSettings({ files, pages: [page([{ path: ['A'], label: 'A', kind: 'json' }, { path: ['A', 'B'], label: 'B', kind: 'switch' }])] })).toThrow('declared twice');
    expect(() => modSettings({ files, pages: [page([{ file: 'g', path: ['A'], label: 'A', kind: 'json' }])] })).toThrow('no known file');
    expect(() => modSettings({ files, pages: [page([]), page([])] })).toThrow('same id');
  });
});

describe('BaseBuildingPlus settings', () => {
  const REAL = fs.readFileSync(path.join(import.meta.dirname, 'bbp/BBP_Settings.test.json'), 'utf8');

  it('describe every value of the file as BBP writes it', () => {
    put('profiles/BaseBuildingPlus/BBP_Settings.json', REAL);
    const settings = readSettings(files(), MISSION, BBP_SETTINGS);
    const leaves = settingLeaves(settings.pages);
    expect(leaves.filter((leaf) => leaf.field.undescribed)).toEqual([]);
    expect(leaves).toHaveLength(Object.keys(JSON.parse(REAL)).length);
    expect(leaves).toHaveLength(41);
    expect(settings.pages.map((page) => page.title)).toEqual(['Building', 'Attachments & locks', 'Raiding', 'Cement mixer']);
    const mixers = leaves.find((leaf) => leaf.path[0] === 'BBP_CementMixerLocations')!.field;
    expect(mixers).toMatchObject({ kind: 'table', columns: [{ label: 'X' }, { label: 'Z' }, { label: 'Height' }, { label: 'Yaw' }, { label: 'Pitch' }, { label: 'Roll' }] });
  });

  it('mutes raiding by tools while BBP_DisableDestroy is on', () => {
    const data = { settings: JSON.parse(REAL) as Record<string, unknown> };
    put('profiles/BaseBuildingPlus/BBP_Settings.json', REAL);
    const all = settingLeaves(readSettings(files(), MISSION, BBP_SETTINGS).pages);
    const inactive = (values: typeof data) => all.filter((leaf) => !conditionHolds(leaf.field.when, leaf.file, values)).map((leaf) => leaf.path[0]);
    expect(data.settings.BBP_DisableDestroy).toBe(1);
    expect(inactive(data)).toEqual([
      'BBP_RaidOnlyDoors',
      'BBP_Tier1RaidTime',
      'BBP_Tier1RaidTools',
      'BBP_Tier1RaidToolDamage',
      'BBP_Tier2RaidTime',
      'BBP_Tier2RaidTools',
      'BBP_Tier2RaidToolDamage',
      'BBP_Tier3RaidTime',
      'BBP_Tier3RaidTools',
      'BBP_Tier3RaidToolDamage',
    ]);
    expect(inactive({ settings: { ...data.settings, BBP_DisableDestroy: 0 } })).toEqual([]);
  });

  it('change a mixer position in place, and add one in the layout BBP writes', () => {
    put('profiles/BaseBuildingPlus/BBP_Settings.json', REAL);
    const { files: read } = readSettings(files(), MISSION, BBP_SETTINGS);
    const mixers = (JSON.parse(REAL) as { BBP_CementMixerLocations: { position: number[]; orientation: number[] }[] }).BBP_CementMixerLocations;
    const moved = [{ ...mixers[0]!, orientation: [90, 0, 0] }, { position: [1, 2, 3], orientation: [0, 0, 0] }];
    const planned = plannedChanges(files(), MISSION, BBP_SETTINGS, {
      revisions: { settings: read[0]!.revision! },
      changes: [{ file: 'settings', path: ['BBP_CementMixerLocations'], value: moved }],
    });
    expect(planned.get('settings')!.changes).toEqual([{ path: ['BBP_CementMixerLocations'], value: moved }]);
  });
});
