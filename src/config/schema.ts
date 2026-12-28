import { z } from 'zod';
import { INSTANCE_BOUNDS } from '../shared/limits.js';
import { MAX_MESSAGE } from '../shared/messages.js';
import { settingsProblem, type CfgValue } from '../shared/settings.js';
import type { ContentConfig, InstanceConfig, ModRef } from '../shared/types.js';

const workshopId = z.string().regex(/^\d+$/, 'Workshop id must be numeric');

const mod = z.strictObject({
  id: workshopId,
  name: z.string().regex(/^[a-z0-9_-]+$/, 'Lowercase letters, digits, - and _ only'),
  title: z.string().optional(),
  requires: z.array(workshopId).optional(),
  unusedEconomyFiles: z.array(z.string().min(1)).optional(),
}) satisfies z.ZodType<ModRef>;

const cfgValue = z.union([z.string(), z.number(), z.array(z.string())]) satisfies z.ZodType<CfgValue>;

/** A value written into serverDZ.cfg: a line break would end its entry. */
const cfgText = z.string().regex(/^[^\r\n]*$/, 'Line breaks are not allowed');

/** The instance settings as `instance.yaml` and the API accept them. */
export const instanceSchema = z.strictObject({
  name: cfgText.min(1),
  maxPlayers: z.number().int().min(INSTANCE_BOUNDS.maxPlayers.min).max(INSTANCE_BOUNDS.maxPlayers.max),
  password: cfgText,
  autoStart: z.boolean(),
  launchArgs: z.array(z.string()),
  keepLogs: z.number().int().min(INSTANCE_BOUNDS.keepLogs.min),
  restart: z.strictObject({
    times: z.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected HH:MM')),
    warnMinutes: z.array(z.number().int().positive()),
    message: z.string(),
  }),
  updates: z.strictObject({
    checkMinutes: z.number().int().min(INSTANCE_BOUNDS.checkMinutes.min),
    game: z.boolean(),
    mods: z.boolean(),
    restartDelayMinutes: z.number().int().min(INSTANCE_BOUNDS.restartDelayMinutes.min),
  }),
  messages: z.strictObject({
    welcome: z.string().max(MAX_MESSAGE),
    recurring: z.array(
      z.strictObject({
        text: z.string().min(1).max(MAX_MESSAGE),
        everyMinutes: z.number().int().min(INSTANCE_BOUNDS.everyMinutes.min).max(INSTANCE_BOUNDS.everyMinutes.max),
        enabled: z.boolean(),
      }),
    ),
  }),
  backup: z.strictObject({
    onRestart: z.boolean(),
    keep: z.number().int().min(INSTANCE_BOUNDS.backupKeep.min),
  }),
}) satisfies z.ZodType<InstanceConfig>;

/** The content as `content.yaml` and the API accept it, with the rules across its keys. */
export const contentSchema = z.strictObject({
  mission: z.string().regex(/^[\w-]+(\.[\w-]+)*$/, 'A folder name: letters, digits, _ and -, parts separated by single dots'),
  mods: z.array(mod),
  serverMods: z.array(mod),
  settings: z.record(z.string().regex(/^[A-Za-z_]\w*$/), cfgValue),
}).superRefine(({ mods, serverMods, settings }, context) => {
  // What the UI refuses as well. Reading holds a file to these too, see `tolerant`.
  const problem = settingsProblem(settings);
  if (problem) context.addIssue({ code: 'custom', path: ['settings'], message: problem });
  const all = [...mods, ...serverMods];
  for (const key of ['id', 'name'] as const) {
    const twice = all.find((mod, index) => all.findIndex((other) => other[key] === mod[key]) !== index);
    // Two mods in one `@name` folder would overwrite each other on the server.
    if (twice) context.addIssue({ code: 'custom', path: ['mods'], message: `Two mods have the ${key === 'id' ? 'Workshop id' : 'folder name'} ${twice[key]}` });
  }
}) satisfies z.ZodType<ContentConfig>;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * `value` in the shape `schema` describes: object keys the schema does not know are dropped at
 * every level, missing ones take their value from `defaults`. Whether the values are valid is not
 * judged here; anything that is not the object or list the schema expects is passed on as it is.
 */
function shaped(schema: z.ZodType, value: unknown, defaults: unknown): unknown {
  if (schema instanceof z.ZodArray && Array.isArray(value)) return value.map((item) => shaped(schema.element as z.ZodType, item, undefined));
  if (!(schema instanceof z.ZodObject) || !isRecord(value)) return value;
  const entries = Object.entries(schema.shape as Record<string, z.ZodType>).flatMap(([key, field]): [string, unknown][] => {
    const fallback = isRecord(defaults) ? defaults[key] : undefined;
    if (value[key] !== undefined) return [[key, shaped(field, value[key], fallback)]];
    return fallback === undefined ? [] : [[key, structuredClone(fallback)]];
  });
  return Object.fromEntries(entries);
}

/**
 * `schema` as a config file is read, so that a file written by an older or newer version still
 * loads: unknown keys are dropped and missing ones filled from `defaults` (see `shaped`). What
 * remains is parsed by `schema` itself, so a file is held to exactly what a save accepts, the
 * rules across keys included: a file edited by hand or brought by a config package gets around
 * none of them.
 */
export const tolerant = <T>(schema: z.ZodType<T>, defaults: T): z.ZodType<T> => z.preprocess((value) => shaped(schema, value, defaults), schema);
