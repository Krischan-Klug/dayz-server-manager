// Settings files of mods, declared by their modules: which top-level keys of which JSON file a card
// shows, and how each is edited. Reading takes the values from the files; a save checks every value
// by its kind and changes only those keys in place (`withValues`), every other byte as the mod wrote it.
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ConfigFiles } from '../config/files.js';
import { revisionOf } from '../config/store.js';
import { HttpError } from '../errors.js';
import { allow } from '../http/access.js';
import type { Routes, Services } from '../http/routes.js';
import { messageOf } from '../shared/format.js';
import { MODULES, type ModuleId } from '../shared/modules.js';
import type { ModSettingField, ModSettings, ModSettingValue } from '../shared/types.js';
import { parseObject, withValues } from './jsonedit.js';
import { changeModFiles, ensureActive } from './module.js';

/** A card of settings of one module, at `/api/modules/<module>/settings/<id>`. */
export interface SettingsCard {
  module: ModuleId;
  id: string;
  groups: { title: string; fields: ModSettingField[] }[];
}

/** A save (`ModSettingsSave`); each value is checked by its field */
const saveRequest = z.object({
  values: z.record(z.string(), z.unknown()),
  revisions: z.record(z.string(), z.string()),
});

/** Names of a list setting, such as item classes */
const listItem = z.string().trim().min(1).max(200);
const MAX_LIST = 500;

/** Whether a value of the file has the form the field edits. */
function fits(field: ModSettingField, value: unknown): value is ModSettingValue {
  if (field.kind === 'switch') return value === 0 || value === 1;
  if (field.kind === 'number') return typeof value === 'number';
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** What a save may set a field to. */
function schemaOf(field: ModSettingField): z.ZodType<ModSettingValue> {
  if (field.kind === 'switch') return z.union([z.literal(0), z.literal(1)]);
  if (field.kind === 'list') return z.array(listItem).max(MAX_LIST);
  let number = z.number();
  if (Number.isInteger(field.step ?? 1)) number = number.int();
  if (field.min !== undefined) number = number.min(field.min);
  if (field.max !== undefined) number = number.max(field.max);
  return number;
}

/** Declares a card; refuses keys that are not unique, since a save names its values by key. */
export function settingsCard(module: ModuleId, id: string, groups: SettingsCard['groups']): SettingsCard {
  const keys = groups.flatMap((group) => group.fields.map((field) => field.key));
  const twice = keys.find((key, index) => keys.indexOf(key) !== index);
  if (twice !== undefined) throw new Error(`${module}/${id}: the key ${twice} is declared twice`);
  return { module, id, groups };
}

/** The text of a file the card shows, refused with a message when the mod has not written it or it is no JSON object. */
function textOf(files: ConfigFiles, module: ModuleId, file: string): { text: string; object: Record<string, unknown> } {
  const text = files.text(file);
  if (text === null) throw new HttpError(409, `${MODULES[module].title} has not written ${path.posix.basename(file)} yet: start the server once`);
  try {
    return { text, object: parseObject(text) };
  } catch (error) {
    throw new HttpError(409, `${file} is not a valid JSON object (${messageOf(error)}); fix it under Config → Files`);
  }
}

const filesOf = (card: SettingsCard) => [...new Set(card.groups.flatMap((group) => group.fields.map((field) => field.file)))];

/** The card with the values of its files. */
export function readSettings(files: ConfigFiles, card: SettingsCard): ModSettings {
  const read = new Map(filesOf(card).map((file) => [file, textOf(files, card.module, file)]));
  const groups = card.groups
    .map(({ title, fields }) => ({
      title,
      fields: fields.flatMap((field) => {
        const value = read.get(field.file)!.object[field.key];
        return fits(field, value) ? [{ ...field, value }] : [];
      }),
    }))
    .filter((group) => group.fields.length > 0);
  return { groups, revisions: Object.fromEntries([...read].map(([file, { text }]) => [file, revisionOf(text)])) };
}

/**
 * The changes a save makes, by file: each value checked by its field, each file at the revision the
 * save is based on. Values equal to the file's are left out; an empty map changes nothing.
 */
export function plannedChanges(files: ConfigFiles, card: SettingsCard, save: z.infer<typeof saveRequest>): Map<string, Record<string, ModSettingValue>> {
  const fields = new Map(card.groups.flatMap((group) => group.fields.map((field) => [field.key, field])));
  const changes = new Map<string, Record<string, ModSettingValue>>();
  for (const [key, raw] of Object.entries(save.values)) {
    const field = fields.get(key);
    if (!field) throw new HttpError(400, `Unknown setting: ${key}`);
    const checked = schemaOf(field).safeParse(raw);
    if (!checked.success) throw new HttpError(400, `${field.label}: ${checked.error.issues[0]?.message ?? 'invalid'}`);
    changes.set(field.file, { ...changes.get(field.file), [key]: checked.data });
  }
  for (const [file, values] of changes) {
    const { text, object } = textOf(files, card.module, file);
    if (save.revisions[file] !== revisionOf(text)) {
      throw new HttpError(409, `${file} was changed on the server since it was loaded. Reload and try again.`, { stale: true });
    }
    for (const [key, value] of Object.entries(values)) {
      if (!fits(fields.get(key)!, object[key])) throw new HttpError(409, `${file} has no setting ${key} of this kind`);
      if (isDeepStrictEqual(object[key], value)) delete values[key];
    }
    if (Object.keys(values).length === 0) changes.delete(file);
  }
  return changes;
}

const cardParams = z.object({ module: z.string(), card: z.string() });

/**
 * The routes of the settings cards the modules declare, at `/api/modules/<module>/settings/<card>`:
 * `GET` the settings, `PUT` a save (`ModSettingsSave`), see `changeModFiles` for when it answers `202`.
 */
export function settingsRoutes(cards: SettingsCard[]): Routes {
  return (app: FastifyInstance, services: Services) => {
    const { files, events } = services;
    /** The card a request names, refused while its module is not active */
    const cardOf = (params: unknown): SettingsCard => {
      const { module, card: id } = cardParams.parse(params);
      const card = cards.find((candidate) => candidate.module === module && candidate.id === id);
      if (!card) throw new HttpError(404, 'No such settings');
      ensureActive(services, card.module);
      return card;
    };

    app.get('/api/modules/:module/settings/:card', allow('config'), async (request): Promise<ModSettings> => readSettings(files, cardOf(request.params)));

    app.put('/api/modules/:module/settings/:card', allow('config'), async (request, reply) => {
      const card = cardOf(request.params);
      const { title } = MODULES[card.module];
      const changes = plannedChanges(files, card, saveRequest.parse(request.body));
      if (changes.size === 0) return readSettings(files, card);
      const write = (changing: () => void) => {
        // Read again: the mod may have written its file since, as it stopped.
        const texts = [...changes].map(([file, values]) => [file, withValues(textOf(files, card.module, file).text, values)] as const);
        changing();
        for (const [file, text] of texts) {
          files.write(file, text);
          events.record('changed', `${title} settings saved: ${file}`);
        }
      };
      return changeModFiles(services, reply, `Applying ${title} settings`, write, () => readSettings(files, card));
    });
  };
}
