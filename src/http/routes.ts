// What the route modules share: the one signature they have, the parts of the manager they receive,
// and the request schemas and answers more than one of them uses.
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AccountStore } from '../accounts.js';
import type { ConfigFiles } from '../config/files.js';
import type { ConfigStore } from '../config/store.js';
import type { CrashReports } from '../crashes.js';
import type { Backups } from '../data/backups.js';
import type { Packages } from '../data/packages.js';
import type { Economy } from '../economy/economy.js';
import type { EventLog } from '../events.js';
import type { Hooks } from '../hooks/hooks.js';
import type { LogFiles } from '../logfiles.js';
import type { LogBus } from '../logs.js';
import type { Maintenance } from '../maintenance/maintenance.js';
import type { Metrics } from '../metrics.js';
import type { AccessLists } from '../players/access.js';
import type { Announcer } from '../players/announcer.js';
import type { Bans } from '../players/bans.js';
import type { KnownPlayers } from '../players/known.js';
import type { ServerController } from '../server/controller.js';
import type { SteamCmd } from '../steam/steamcmd.js';
import type { Workshop } from '../steam/workshop.js';
import type { UserStore } from '../users.js';
import type { Auth } from './auth.js';

/** The parts of the manager the routes work with, as main.ts builds them. Every route module receives all of them. */
export interface Services {
  auth: Auth;
  users: UserStore;
  /** COOKIE_SECURE, see docs/deploying.md */
  secureCookies: boolean;
  accounts: AccountStore;
  store: ConfigStore;
  files: ConfigFiles;
  economy: Economy;
  packages: Packages;
  controller: ServerController;
  maintenance: Maintenance;
  steam: Pick<SteamCmd, 'checkLogin' | 'installed'>;
  workshop: Workshop;
  events: EventLog;
  hooks: Hooks;
  backups: Backups;
  crashes: CrashReports;
  players: { announcer: Announcer; known: KnownPlayers; bans: Bans; access: AccessLists };
  log: LogBus;
  logFiles: LogFiles;
  metrics: Metrics;
  /** The manager's version, from package.json */
  version: string;
  /** ALLOW_PRIVATE_HOOKS, see docs/hooks.md */
  allowPrivateHooks: boolean;
}

/** A route module: registers the routes of one subject, each with its access level (`allow`). */
export type Routes = (app: FastifyInstance, services: Services) => void;

/** Routes that carry a whole config file: room for the largest editable one, JSON-encoded */
export const FILE_BODY = { bodyLimit: 16 * 1024 * 1024 };

/** The parameters of a route to an item by its name, such as `/api/users/:name`. */
export const nameParams = z.object({ name: z.string() });

/** A file by its path, such as `?path=db/types.xml`. */
export const pathQuery = z.object({ path: z.string().min(1) });

/** A line of text a request carries: an RCon command, a Workshop link. */
export const shortText = z.string().trim().min(1).max(500);

/**
 * The `content-disposition` of a download named `name` (RFC 6266). A header carries only plain
 * ASCII, so a name with other characters, such as a mod file with an umlaut, adds its UTF-8 form
 * as `filename*`, and `filename` keeps a stand-in for clients that do not read it.
 */
export function attachment(name: string): string {
  const plain = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  if (plain === name) return `attachment; filename="${name}"`;
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${plain}"; filename*=UTF-8''${encoded}`;
}

/** Answers with a file as a download, by default a `.tar.gz` archive. */
export const download = (reply: FastifyReply, file: string, type = 'application/gzip', body: Readable = fs.createReadStream(file)) =>
  reply.header('content-type', type).header('content-disposition', attachment(path.basename(file))).send(body);

/**
 * Answers a request for an operation by hand that has begun. Every such route has one shape: it
 * checks the request first, which refuses with its 4xx while nothing has changed; only then the
 * operation begins (`maintenance.manual`, with the last refusal: 409 while another one runs),
 * and from there it runs on its own: 202 at once, the outcome shows in the status, the log and
 * the history. What only the running operation finds out (nothing to back up yet, a server
 * container that does not answer) is such an outcome, not a refusal.
 */
export function detached(reply: FastifyReply, operation: Promise<void>) {
  operation.catch(() => {});
  return reply.status(202).send({ ok: true });
}
