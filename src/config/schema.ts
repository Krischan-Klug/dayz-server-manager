import { z } from 'zod';
import { MAX_MESSAGE } from '../shared/messages.js';
import { MAX_PLAYERS, settingsProblem, type CfgValue } from '../shared/settings.js';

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
  maxPlayers: z.number().int().min(1).max(MAX_PLAYERS),
  /** Password to join, empty for a public server */
  password: cfgText,
  autoStart: z.boolean(),
  launchArgs: z.array(z.string()),
  /** Logs and dumps of this many server starts are kept, per kind of file */
  keepLogs: z.number().int().min(1),
  restart: z.strictObject({
    /** Local times, HH:MM */
    times: z.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected HH:MM')),
    warnMinutes: z.array(z.number().int().positive()),
    /** In-game warning; `{minutes}` and `{reason}` are replaced */
    message: z.string(),
  }),
  updates: z.strictObject({
    /** How often to ask Steam for game and mod updates */
    checkMinutes: z.number().int().min(2),
    /** Install game updates on every start and plan a restart when one is released */
    game: z.boolean(),
    /** The same for mod updates */
    mods: z.boolean(),
    /** Countdown of a restart planned for an update */
    restartDelayMinutes: z.number().int().min(0),
  }),
  messages: z.strictObject({
    /** Sent to each player who joins, empty for none; `{name}` is replaced */
    welcome: z.string().max(MAX_MESSAGE),
    /** Sent to everyone, counted from the server start */
    recurring: z.array(
      z.strictObject({
        text: z.string().min(1).max(MAX_MESSAGE),
        everyMinutes: z.number().int().min(1).max(24 * 60),
        enabled: z.boolean(),
      }),
    ),
  }),
  backup: z.strictObject({
    /** Create a backup on every planned restart */
    onRestart: z.boolean(),
    /** Automatic backups to keep; manual and uploaded ones stay until deleted */
    keep: z.number().int().min(1),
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
  // What the UI refuses as well; a content.yaml from a package or written by hand must not get around it.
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

function loosen(schema: z.ZodType, defaults: unknown): z.ZodType {
  if (schema instanceof z.ZodObject) {
    const shape = Object.entries(schema.shape as Record<string, z.ZodType>).map(([key, field]) => {
      const fallback = (defaults as Record<string, unknown> | undefined)?.[key];
      const loose = loosen(field, fallback);
      return [key, fallback === undefined ? loose : loose.default(() => structuredClone(fallback))];
    });
    return z.object(Object.fromEntries(shape));
  }
  if (schema instanceof z.ZodArray) return z.array(loosen(schema.element as z.ZodType, undefined));
  return schema;
}

/**
 * `schema` as a config file is read, so that a file written by an older or newer version still
 * loads: object keys it does not know are dropped at every level, missing ones take their value
 * from `defaults`. Values of known keys are still validated; saves use the strict `schema`.
 */
export const tolerant = <T>(schema: z.ZodType<T>, defaults: T): z.ZodType<T> => loosen(schema, defaults) as z.ZodType<T>;
