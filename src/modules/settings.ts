// The settings of mod modules: each declares its JSON files and pages of fields over them. Reading
// shows the declared fields a file holds plus every value no field describes; a save checks each
// value by its field and changes it in place (`withChanges`), every other byte as the mod wrote it.
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ConfigFiles } from '../config/files.js';
import { revisionOf } from '../config/store.js';
import { HttpError } from '../errors.js';
import { allow } from '../http/access.js';
import type { Routes, Services } from '../http/routes.js';
import { messageOf } from '../shared/format.js';
import { sameValue, settingKey, settingLeaves, startsWith, valueAt } from '../shared/modSettings.js';
import { MODULES, type ModuleId } from '../shared/modules.js';
import { missionPath } from '../server/layout.js';
import type { ModField, ModPath, ModSettings, ModSettingsDeclaration, ModSettingsFile, ModSettingsPage, ModSettingsSection } from '../shared/types.js';
import { describe, present, problemOf, uncovered } from './fields.js';
import { parseJson, withChanges } from './jsonedit.js';
import { changeModFiles, ensureActive } from './module.js';

/** The settings a module declares, at `/api/modules/<module>/settings`. */
export interface ModuleSettings extends ModSettingsDeclaration {
  module: ModuleId;
}

/** The file a field of a section is in. */
const fileOfField = (field: ModField, section: ModSettingsSection) => field.file ?? section.file;

/** The fields of a page, each with its file. */
const pageFields = (page: ModSettingsPage) => page.sections.flatMap((section) => section.fields.map((field) => ({ field, file: fileOfField(field, section) })));

/** The page that shows a file's values no field describes: the one that shows the file whole, else none. */
const ownerOf = (pages: ModSettingsPage[], file: string) => pages.find((page) => page.files?.includes(file));

/**
 * Declares a module's settings. Refuses what a save could not name for sure: a field without a known
 * file, a value declared twice or inside another, pages with the same id, a file two pages show whole.
 */
export function modSettings(module: ModuleId, declaration: ModSettingsDeclaration): ModuleSettings {
  const fail = (problem: string) => {
    throw new Error(`${module} settings: ${problem}`);
  };
  const { files, pages } = declaration;
  const ids = pages.map((page) => page.id);
  if (new Set(ids).size !== ids.length) fail('two pages have the same id');
  const declared = new Map<string, ModPath[]>();
  for (const page of pages) {
    for (const file of page.files ?? []) {
      if (!files[file]) fail(`page ${page.id} names the unknown file ${file}`);
      if (ownerOf(pages, file) !== page) fail(`the file ${file} is shown whole on two pages`);
    }
    for (const { field, file } of pageFields(page)) {
      if (!file || !files[file]) fail(`${field.label} has no known file`);
      if (field.when?.file && !files[field.when.file]) fail(`${field.label} depends on the unknown file ${field.when.file}`);
      const paths = declared.get(file!) ?? [];
      if (paths.some((other) => startsWith(other, field.path) || startsWith(field.path, other))) fail(`${field.path.join('.')} of ${file} is declared twice`);
      declared.set(file!, [...paths, field.path]);
    }
  }
  return { module, files, pages };
}

/** A file of the settings as it is now. */
function readFile(files: ConfigFiles, mission: string, id: string, declaration: ModuleSettings['files'][string]): ModSettingsFile {
  const where = declaration.mission ? missionPath(mission, declaration.path) : declaration.path;
  const text = files.text(where);
  if (text === null) return { id, path: where, state: 'missing' };
  try {
    return { id, path: where, state: 'ok', revision: revisionOf(text), data: parseJson(text) };
  } catch (error) {
    return { id, path: where, state: 'invalid', error: messageOf(error), revision: revisionOf(text) };
  }
}

/** The fields for the values of a file no declared field reaches, in a section "Other". */
function otherSection(file: ModSettingsFile, declared: ModPath[], several: boolean): ModSettingsSection | null {
  const fields = uncovered(declared, file.data).map((at) => ({ ...describe(at, valueAt(file.data, at), at.join(' › ') || path.posix.basename(file.path)), file: file.id }));
  if (fields.length === 0) return null;
  return {
    title: several ? `Other in ${path.posix.basename(file.path)}` : 'Other',
    help: 'Values of the file the manager has no description for, edited by their type.',
    file: file.id,
    fields,
  };
}

/**
 * A module's settings as they are: the declared fields the files hold, each with its file, and the
 * values no field describes on the page that shows their file whole, or on a page of their own.
 */
export function readSettings(files: ConfigFiles, mission: string, settings: ModuleSettings): ModSettings {
  const read = Object.entries(settings.files).map(([id, declaration]) => readFile(files, mission, id, declaration));
  const byId = new Map(read.map((file) => [file.id, file]));
  const declared = (id: string) => settings.pages.flatMap((page) => pageFields(page).filter(({ file }) => file === id).map(({ field }) => field.path));
  const others = (ids: string[]) =>
    ids.flatMap((id) => {
      const file = byId.get(id)!;
      return file.state === 'ok' ? (otherSection(file, declared(id), ids.length > 1) ?? []) : [];
    });

  const pages = settings.pages.map((page): ModSettingsPage => {
    const sections = page.sections.flatMap((section): ModSettingsSection[] => {
      const fields = section.fields.flatMap((declaredField) => {
        const file = byId.get(fileOfField(declaredField, section)!)!;
        if (file.state !== 'ok') return [];
        return present({ ...declaredField, file: file.id }, valueAt(file.data, declaredField.path)) ?? [];
      });
      return fields.length > 0 ? [{ ...section, fields }] : [];
    });
    const owned = page.files ?? [];
    const shown = [...new Set([...owned, ...pageFields(page).map(({ file }) => file!)])];
    return { ...page, files: shown, sections: [...sections, ...others(owned)] };
  });
  // A file no page shows whole gets a page of its own for the rest.
  const unowned = read.filter((file) => !ownerOf(settings.pages, file.id));
  for (const file of unowned) {
    const name = path.posix.basename(file.path, '.json');
    pages.push({ id: `file-${file.id}`, title: name, files: [file.id], sections: others([file.id]) });
  }
  return { pages: pages.filter((page) => page.sections.length > 0 || page.files!.some((id) => byId.get(id)!.state !== 'ok')), files: read };
}

const saveRequest = z.object({
  changes: z.array(z.object({ file: z.string(), path: z.array(z.union([z.string(), z.number().int().min(0)])), value: z.unknown() })).max(10_000),
  revisions: z.record(z.string(), z.string()),
});
type SaveRequest = z.infer<typeof saveRequest>;

/** The changes of a save by file, as `withChanges` takes them, with where the file lies. */
type Planned = Map<string, { path: string; changes: { path: ModPath; value: unknown }[] }>;

/**
 * The changes a save makes, by file id: each names a field of the settings as they are now and is
 * checked by it, each file at the revision the save is based on. Values equal to the file's are left
 * out; an empty map changes nothing.
 */
export function plannedChanges(files: ConfigFiles, mission: string, settings: ModuleSettings, save: SaveRequest): Planned {
  const current = readSettings(files, mission, settings);
  const leaves = new Map(settingLeaves(current.pages).map((leaf) => [leaf.key, leaf]));
  const byId = new Map(current.files.map((file) => [file.id, file]));
  const planned: Planned = new Map();
  const seen = new Set<string>();
  for (const { file: id, path: at, value } of save.changes) {
    const key = settingKey(id, at);
    if (seen.has(key)) throw new HttpError(400, `${at.join('.')} is changed twice`);
    seen.add(key);
    const leaf = leaves.get(key);
    if (!leaf) throw new HttpError(400, `Unknown setting: ${at.join('.')} of ${id}`);
    if (leaf.field.readOnly) throw new HttpError(400, `${leaf.field.label} is set by the mod itself`);
    const file = byId.get(id)!;
    const old = valueAt(file.data, at);
    const problem = problemOf(leaf.field, value, old);
    if (problem) throw new HttpError(400, `${leaf.field.label}: ${problem}`);
    if (save.revisions[id] !== file.revision) {
      throw new HttpError(409, `${file.path} was changed on the server since it was loaded. Reload and try again.`, { stale: true, file: id });
    }
    if (sameValue(old, value)) continue;
    const entry = planned.get(id) ?? { path: file.path, changes: [] };
    entry.changes.push({ path: at, value });
    planned.set(id, entry);
  }
  return planned;
}

/**
 * The routes of the modules' settings, at `/api/modules/<module>/settings`: `GET` the settings, `PUT`
 * a save (`ModSettingsSave`) of any of its pages; see `changeModFiles` for when it answers `202`.
 */
export function settingsRoutes(all: ModuleSettings[]): Routes {
  return (app: FastifyInstance, services: Services) => {
    const { files, events, store } = services;
    const mission = () => store.load().content.mission;
    /** The settings a request names, refused while their module is not active */
    const settingsOf = (params: unknown): ModuleSettings => {
      const { module } = z.object({ module: z.string() }).parse(params);
      const settings = all.find((candidate) => candidate.module === module);
      if (!settings) throw new HttpError(404, 'No such settings');
      ensureActive(services, settings.module);
      return settings;
    };

    app.get('/api/modules/:module/settings', allow('config'), async (request): Promise<ModSettings> => readSettings(files, mission(), settingsOf(request.params)));

    app.put('/api/modules/:module/settings', allow('config'), async (request, reply) => {
      const settings = settingsOf(request.params);
      const { title } = MODULES[settings.module];
      const planned = plannedChanges(files, mission(), settings, saveRequest.parse(request.body));
      if (planned.size === 0) return readSettings(files, mission(), settings);
      const write = (changing: () => void) => {
        // Read again: the mod may have written its files since, as it stopped.
        const texts = [...planned.values()].map(({ path: where, changes }) => {
          const text = files.text(where);
          if (text === null) throw new Error(`${where} is gone`);
          return [where, withChanges(text, changes)] as const;
        });
        changing();
        for (const [where, text] of texts) files.write(where, text);
        events.record('changed', `${title} settings saved: ${texts.map(([where]) => where).join(', ')}`);
      };
      return changeModFiles(services, reply, `Applying ${title} settings`, write, () => readSettings(files, mission(), settings));
    });
  };
}
