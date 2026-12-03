import { z } from 'zod';
import { INSTANCE_BOUNDS } from '../shared/limits.js';
import { MAX_MESSAGE } from '../shared/messages.js';
import { settingsProblem, type CfgValue } from '../shared/settings.js';

const workshopId = z.string().regex(/^\d+$/, 'Workshop id must be numeric');

const mod = z.strictObject({
  /** Steam Workshop id */
  id: workshopId,
  /** Folder name on the server, becomes `@name` */
  name: z.string().regex(/^[a-z0-9_-]+$/, 'Lowercase letters, digits, - and _ only'),
  /** Workshop title, stored so the UI does not need to ask Steam */
  title: z.string().optional(),
  /** Workshop ids of the items this mod requires */
  requires: z.array(workshopId).optional(),
});

const cfgValue = z.union([z.string(), z.number(), z.array(z.string())]) satisfies z.ZodType<CfgValue>;

/** A value written into serverDZ.cfg: a line break would end its entry. */
const cfgText = z.string().regex(/^[^\r\n]*$/, 'Line breaks are not allowed');

/**
 * Settings of this one installation. They stay local and are never part of a config package:
 * a dev and a production instance differ here on purpose.
 */
export const instanceSchema = z.strictObject({
  /** Server name in the browser (hostname) */
  name: cfgText.min(1),
  maxPlayers: z.number().int().min(INSTANCE_BOUNDS.maxPlayers.min).max(INSTANCE_BOUNDS.maxPlayers.max),
  /** Password to join, empty for a public server */
  password: cfgText,
  autoStart: z.boolean(),
  launchArgs: z.array(z.string()),
  /** Logs and dumps of this many server starts are kept, per kind of file */
  keepLogs: z.number().int().min(INSTANCE_BOUNDS.keepLogs.min),
  restart: z.strictObject({
    /** Local times, HH:MM */
    times: z.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected HH:MM')),
    warnMinutes: z.array(z.number().int().positive()),
    /** In-game warning; `{minutes}` and `{reason}` are replaced */
    message: z.string(),
  }),
  updates: z.strictObject({
    /** How often to ask Steam for game and mod updates */
    checkMinutes: z.number().int().min(INSTANCE_BOUNDS.checkMinutes.min),
    /** Install game updates on every start and plan a restart when one is released */
    game: z.boolean(),
    /** The same for mod updates */
    mods: z.boolean(),
    /** Countdown of a restart planned for an update */
    restartDelayMinutes: z.number().int().min(INSTANCE_BOUNDS.restartDelayMinutes.min),
  }),
  messages: z.strictObject({
    /** Sent to each player who joins, empty for none; `{name}` is replaced */
    welcome: z.string().max(MAX_MESSAGE),
    /** Sent to everyone, counted from the server start */
    recurring: z.array(
      z.strictObject({
        text: z.string().min(1).max(MAX_MESSAGE),
        everyMinutes: z.number().int().min(INSTANCE_BOUNDS.everyMinutes.min).max(INSTANCE_BOUNDS.everyMinutes.max),
        enabled: z.boolean(),
      }),
    ),
  }),
  backup: z.strictObject({
    /** Create a backup on every planned restart */
    onRestart: z.boolean(),
    /** Automatic backups to keep; manual and uploaded ones stay until deleted */
    keep: z.number().int().min(INSTANCE_BOUNDS.backupKeep.min),
  }),
});

/**
 * What the server is: mission, mods and gameplay settings. Config packages carry it, with the
 * mission folder and profiles/, from one instance to another.
 */
export const contentSchema = z.strictObject({
  /** Mission folder inside mpmissions/, e.g. dayzOffline.chernarusplus */
  mission: z.string().regex(/^[\w-]+(\.[\w-]+)*$/, 'A folder name: letters, digits, _ and -, parts separated by single dots'),
  mods: z.array(mod),
  serverMods: z.array(mod),
  /** serverDZ.cfg entries, passed through as they are */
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
});

export type InstanceConfig = z.infer<typeof instanceSchema>;
export type ContentConfig = z.infer<typeof contentSchema>;
export type ModRef = ContentConfig['mods'][number];

export interface ServerConfig {
  instance: InstanceConfig;
  content: ContentConfig;
}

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
