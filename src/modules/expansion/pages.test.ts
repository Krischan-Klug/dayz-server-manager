import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigFiles } from '../../config/files.js';
import { settingLeaves } from '../../shared/modSettings.js';
import type { ModField } from '../../shared/types.js';
import { testFolder } from '../../testing.js';
import { readSettings } from '../settings.js';
import catalog from './catalog.json' with { type: 'json' };
import { EXPANSION_PAGES, EXPANSION_SETTINGS } from './expansion.js';

const name = (file: { path: string }) => file.path.split('/').pop()!;

/** Every field the declaration shows, by file and catalogue path (`a.b`, `a[].b`), with the list it stands in. */
function shown(): { file: string; path: string; field: ModField; siblings: ModField[] }[] {
  const out: { file: string; path: string; field: ModField; siblings: ModField[] }[] = [];
  const walk = (fields: ModField[], file: string, prefix: string) => {
    for (const field of fields) {
      const own = field.path.join('.');
      const full = prefix ? `${prefix}.${own}` : own;
      out.push({ file, path: full, field, siblings: fields });
      if (field.kind === 'object') walk(field.fields, file, full);
      if (field.kind === 'table') walk(field.columns, file, `${full}[]`);
    }
  };
  for (const page of EXPANSION_SETTINGS.pages) for (const section of page.sections) for (const field of section.fields) walk([field], field.file ?? section.file!, '');
  return out;
}

/** The overrides of all pages, by `File.json:path`. */
function overrides(): Map<string, { label?: string }> {
  const out = new Map<string, { label?: string }>();
  for (const page of EXPANSION_PAGES) {
    for (const [key, override] of Object.entries(page.fields ?? {})) out.set(key.includes(':') ? key : `${page.file}:${key}`, override);
  }
  return out;
}

describe('Expansion pages', () => {
  it('show every file of the catalogue whole on one page', () => {
    const owned = EXPANSION_SETTINGS.pages.flatMap((page) => page.files ?? []);
    expect(owned.sort()).toEqual(catalog.files.map(name).sort());
  });

  it('give every field they show a label by hand, unique among its neighbours', () => {
    const labels = overrides();
    const fields = shown();
    const unlabelled = fields.filter(({ file, path }) => path !== 'm_Version' && !labels.get(`${file}:${path}`)?.label?.trim()).map(({ file, path }) => `${file}:${path}`);
    expect(unlabelled).toEqual([]);
    for (const { field, siblings } of fields) {
      expect(field.label.trim()).not.toBe('');
      expect(siblings.filter((other) => other.label === field.label).length, `label ${field.label}`).toBe(1);
    }
    // Every catalogue field is shown, unless it lies inside one edited as JSON.
    const paths = new Set(fields.map(({ file, path }) => `${file}:${path}`));
    const json = fields.filter(({ field }) => field.kind === 'json').map(({ file, path }) => `${file}:${path}`);
    // An object counts as shown when some of its fields are named one by one.
    for (const key of [...paths]) for (let cut = key.lastIndexOf('.'); cut > key.indexOf(':'); cut = key.lastIndexOf('.', cut - 1)) paths.add(key.slice(0, cut));
    const missing = catalog.files.flatMap((file) =>
      file.fields.map((field) => `${name(file)}:${field.path}`).filter((key) => !paths.has(key) && !json.some((outer) => key.startsWith(`${outer}.`) || key.startsWith(`${outer}[]`) || key.startsWith(`${outer}{}`))),
    );
    expect(missing).toEqual([]);
  });

  it('keep labels of sections unique on a page', () => {
    for (const page of EXPANSION_SETTINGS.pages) {
      const titles = page.sections.map((section) => section.title);
      expect(new Set(titles).size, page.id).toBe(titles.length);
    }
  });
});

// With EXPANSION_DEV_FILES set to a folder holding profiles/ExpansionMod/Settings and
// mission/expansion/settings of a server, every value of those files must be described.
const dev = process.env.EXPANSION_DEV_FILES;
describe.skipIf(!dev)('Expansion pages against the files of a server', () => {
  const { at, put } = testFolder();
  it('describe every value', () => {
    const copy = (from: string, to: string) => {
      for (const entry of fs.readdirSync(from)) put(`${to}/${entry}`, fs.readFileSync(path.join(from, entry), 'utf8'));
    };
    copy(path.join(dev!, 'profiles/ExpansionMod/Settings'), 'profiles/ExpansionMod/Settings');
    copy(path.join(dev!, 'mission/expansion/settings'), 'mpmissions/m/expansion/settings');
    const settings = readSettings(new ConfigFiles(at(), () => 'm'), 'm', EXPANSION_SETTINGS);
    expect(settings.files.filter((file) => file.state !== 'ok').map((file) => file.path)).toEqual([]);
    const undescribed = settingLeaves(settings.pages)
      .filter((leaf) => leaf.field.undescribed)
      .map((leaf) => `${leaf.file}:${leaf.path.join('.')}`);
    expect(undescribed).toEqual([]);
  });
});
