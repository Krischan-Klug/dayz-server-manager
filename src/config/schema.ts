import { z } from 'zod';
import { MAX_MESSAGE } from '../shared/messages.js';
import { EVENT_TYPES } from '../shared/types.js';

const workshopId = z.string().regex(/^\d+$/, 'Workshop id must be numeric');

/*
 * Compatibility rule of content.yaml, the instance's own and the one inside a config package:
 * keys this version does not know are ignored, so packages written by older or newer versions
 * stay importable. The values of known keys are still validated. Hence `z.object`, not
 * `z.strictObject`, for everything in the content.
 */

const mod = z.object({
  /** Steam Workshop id */
  id: workshopId,
  /** Folder name on the server, becomes `@name` */
  name: z.string().regex(/^[a-z0-9_-]+$/, 'Lowercase letters, digits, - and _ only'),
  /** Workshop title, stored so the UI does not need to ask Steam */
  title: z.string().optional(),
  /** Workshop ids of the items this mod requires */
  requires: z.array(workshopId).optional(),
});

/** Value of a serverDZ.cfg entry. Arrays are written as `key[] = {...}`. */
const settingValue = z.union([z.string(), z.number(), z.array(z.string())]);

/**
 * Settings of this one installation. They stay local and are never part of a config package:
 * a dev and a production instance differ here on purpose.
 */
export const instanceSchema = z.strictObject({
  /** Server name in the browser (hostname) */
  name: z.string().min(1),
  maxPlayers: z.number().int().min(1).max(127),
  /** Password to join, empty for a public server */
  password: z.string(),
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
  notifications: z.strictObject({
    /** Discord webhook URL, empty turns notifications off */
    discordWebhook: z.union([z.literal(''), z.url({ protocol: /^https?$/ })]),
    /** Event types to send */
    events: z.array(z.enum(EVENT_TYPES)),
  }),
});

/**
 * What the server is: mission, mods and gameplay settings. Together with the mission's config
 * files this is the content; config packages carry it, and profiles/, from one instance to another.
 */
export const contentSchema = z.object({
  /** Mission folder inside mpmissions/, e.g. dayzOffline.chernarusplus */
  mission: z.string().regex(/^[\w-]+(\.[\w-]+)*$/, 'A folder name: letters, digits, _ and -, parts separated by single dots'),
  mods: z.array(mod),
  serverMods: z.array(mod),
  /** serverDZ.cfg entries, passed through as they are */
  settings: z.record(z.string().regex(/^[A-Za-z_]\w*$/), settingValue),
});

export type InstanceConfig = z.infer<typeof instanceSchema>;
export type ContentConfig = z.infer<typeof contentSchema>;
export type ModRef = ContentConfig['mods'][number];

export interface ServerConfig {
  instance: InstanceConfig;
  content: ContentConfig;
}
