import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z, ZodError } from 'zod';
import type { Backups } from '../backups.js';
import { checkContent } from '../checks/content.js';
import { syntaxError } from '../checks/syntax.js';
import type { ConfigFiles } from '../config/files.js';
import type { ConfigStore } from '../config/store.js';
import type { CrashReports } from '../crashes.js';
import type { Economy } from '../economy/economy.js';
import { HttpError, messageOf } from '../errors.js';
import type { EventLog } from '../events.js';
import type { Hooks } from '../hooks/hooks.js';
import type { LogFiles } from '../logfiles.js';
import type { LogBus } from '../logs.js';
import type { Maintenance } from '../maintenance/maintenance.js';
import type { Metrics } from '../metrics.js';
import type { Packages } from '../packages.js';
import type { SecretStore } from '../secrets.js';
import type { ServerController } from '../server/controller.js';
import { EVENT_GROUPS } from '../shared/hooks.js';
import {
  BACKUP_PARTS,
  EVENT_HISTORY,
  METRIC_RANGES,
  WIPE_SCOPES,
  type ApplyRequest,
  type Backup,
  type Checks,
  type ConfigPackage,
  type ConfigState,
  type FileComparison,
  type LogChunk,
  type LogEntry,
  type LogFile,
  type LogSearch,
  type Metrics as MetricsView,
  type RestoreRequest,
  type ServerAction,
  type Status,
  type WorkshopItem,
} from '../shared/types.js';
import type { SteamCmd } from '../steam/steamcmd.js';
import type { Workshop } from '../steam/workshop.js';
import type { UserStore } from '../users.js';
import { accessControl, allow } from './access.js';
import type { Auth } from './auth.js';
import { contentChange, instanceChange, rconText } from './changes.js';
import { hookRoutes } from './hooks.js';
import { playerRoutes, type PlayerOptions } from './players.js';
import { securityHooks } from './security.js';
import { sessionRoutes } from './session.js';
import { userRoutes } from './users.js';

export interface AppOptions {
  uiDir: string;
  auth: Auth;
  users: UserStore;
  /** TRUST_PROXY, see docs/deploying.md */
  trustProxy: boolean | number | string;
  /** COOKIE_SECURE, see docs/deploying.md */
  secureCookies: boolean;
  secrets: SecretStore;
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
  players: Omit<PlayerOptions, 'command' | 'record' | 'store' | 'restartNeeded'>;
  log: LogBus;
  logFiles: LogFiles;
  metrics: Metrics;
}

const SSE_HEARTBEAT_MS = 25_000;
/** Default body limit: settings and small requests */
const BODY_LIMIT = 1024 * 1024;
/** Routes that carry a whole config file: room for the largest editable one, JSON-encoded */
const FILE_BODY = { bodyLimit: 16 * 1024 * 1024 };

const pathQuery = z.object({ path: z.string().min(1) });
const nameParams = z.object({ name: z.string() });
const text = z.string().trim().min(1).max(500);
/** The config revision a save is based on */
const revisionField = z.string().min(1);

/** Instance settings a start writes into serverDZ.cfg or the launch arguments. */
const START_SETTINGS = ['name', 'maxPlayers', 'password', 'launchArgs'] as const;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const download = (reply: FastifyReply, file: string, type = 'application/gzip', body: Readable = fs.createReadStream(file)) =>
  reply
    .header('content-type', type)
    .header('content-disposition', `attachment; filename="${path.basename(file)}"`)
    .send(body);

/** Parts of a log file: 256 KB by default, at most 1 MB */
const logRange = z.object({
  before: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(1024 * 1024).default(256 * 1024),
});

/** The body of an archive upload, as a stream. */
function uploaded(request: FastifyRequest): Readable {
  if (!(request.body instanceof Readable)) throw new HttpError(400, 'Expected a .tar.gz file');
  return request.body;
}

/** Who may use a route, by area; see `PERMISSIONS`. */
const view = allow('view');
const server = allow('server');
const config = allow('config');
const data = allow('data');

export function buildApp(options: AppOptions): FastifyInstance {
  const { store, files, economy, packages, controller, maintenance, workshop, events, backups, crashes, log, logFiles, metrics } = options;
  const { trustProxy, users, secrets } = options;
  const { record } = events;
  const app = Fastify({
    bodyLimit: BODY_LIMIT,
    // A number trusts that many proxies in front of the manager.
    trustProxy: typeof trustProxy === 'number' ? (_address: string, hop: number) => hop < trustProxy : trustProxy,
  });

  securityHooks(app);
  accessControl(app, { auth: options.auth, setupOpen: () => !secrets.isSetUp && !users.hasBuiltIn });

  // Uploaded archives arrive as the raw file and are streamed to disk by their route, which limits their size.
  app.addContentTypeParser('application/gzip', (_request, payload, done) => done(null, payload));

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof HttpError) return reply.status(error.status).send({ ...error.details, error: error.message });
    if (error instanceof ZodError) {
      const issue = error.issues[0];
      return reply.status(400).send({ error: `${issue?.path.join('.') || 'input'}: ${issue?.message}` });
    }
    // Fastify's own refusals of a request, such as a body that is too large or not JSON.
    const status = (error as { statusCode?: number }).statusCode;
    if (status !== undefined && status >= 400 && status < 500) return reply.status(status).send({ error: messageOf(error) });
    // Anything else is a fault of the manager: the details go to the log, not to the browser.
    log.push('manager', `HTTP error in ${request.method} ${request.url.split('?')[0]}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    return reply.status(500).send({ error: 'Internal error, see the manager log' });
  });

  /** Every write the next start applies goes through here. */
  const restartNeeded = () => controller.markRestartNeeded();

  // --- Session, setup, accounts and users -----------------------------------

  sessionRoutes(app, {
    auth: options.auth,
    users,
    secureCookies: options.secureCookies,
    secrets,
    steam: options.steam,
    workshop,
    store,
    server: controller,
    start: () => maintenance.act('start'),
    record,
  });
  userRoutes(app, users, record);

  app.get('/api/health', allow('public'), async () => ({ ok: true }));

  // --- Server --------------------------------------------------------------

  app.get('/api/status', view, async (): Promise<Status> => {
    const { instance, content } = store.load();
    return { name: instance.name, maxPlayers: instance.maxPlayers, mission: content.mission, ...controller.status(), ...maintenance.status() };
  });

  app.post('/api/server/:action', server, async (request, reply) => {
    const { action } = z.object({ action: z.enum(['start', 'stop', 'restart'] satisfies ServerAction[]) }).parse(request.params);
    if (controller.busy) throw new HttpError(409, 'Another operation is in progress');

    // Long-running: the outcome shows up in the status and the log, not in this response.
    maintenance.act(action).catch(() => {});
    return reply.status(202).send({ ok: true });
  });

  app.post('/api/restart/plan', server, async (request) => {
    const { minutes } = z.object({ minutes: z.number().int().min(1).max(24 * 60) }).parse(request.body);
    const restart = maintenance.planManual(minutes);
    record('changed', `Restart planned in ${minutes} minute${minutes === 1 ? '' : 's'}`);
    return { restart };
  });

  app.delete('/api/restart/plan', server, async () => {
    await maintenance.cancel();
    record('changed', 'Planned restart cancelled');
    return { ok: true };
  });

  app.post('/api/updates/check', server, async () => maintenance.checkUpdates());

  app.post('/api/updates/apply', server, async () => maintenance.applyUpdates());

  app.get('/api/events', view, async (request) => {
    const { limit, group } = z
      .object({ limit: z.coerce.number().int().min(1).max(EVENT_HISTORY).default(50), group: z.enum(EVENT_GROUPS).optional() })
      .parse(request.query);
    // A crash keeps its report only while the report is kept.
    return events.list(limit, group).map(({ report, ...event }) => (report && crashes.has(report) ? { ...event, report } : event));
  });

  hookRoutes(app, options.hooks, record);

  app.post('/api/rcon', server, async (request) => {
    const { command } = z.object({ command: text }).parse(request.body);
    const response = await controller.command(command);
    record('changed', rconText(command));
    return { response };
  });

  playerRoutes(app, { ...options.players, command: (command) => controller.command(command), store, restartNeeded, record });

  app.get('/api/metrics', view, async (request): Promise<MetricsView> => {
    const { range } = z.object({ range: z.enum(METRIC_RANGES).default('1h') }).parse(request.query);
    return metrics.query(range);
  });

  // --- Logs ----------------------------------------------------------------

  /** The manager's log and the game's output as Server-Sent Events: the retained lines first, then live. */
  app.get('/api/logs/live', view, (request, reply) => {
    reply.hijack();
    const response = reply.raw;
    response.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
    });
    const send = (entry: LogEntry) => response.write(`data: ${JSON.stringify(entry)}\n\n`);
    log.history().forEach(send);
    const unsubscribe = log.subscribe(send);
    const heartbeat = setInterval(() => response.write(': ping\n\n'), SSE_HEARTBEAT_MS);
    request.raw.on('close', () => {
      unsubscribe();
      clearInterval(heartbeat);
    });
  });

  /** The game's log files. */
  app.get('/api/logs', view, async (): Promise<LogFile[]> => logFiles.list());

  /** Whole lines ending at byte `before`, the end of the file without it. */
  app.get('/api/logs/:name', view, async (request): Promise<LogChunk> => {
    const { before, limit } = logRange.parse(request.query);
    return logFiles.read(nameParams.parse(request.params).name, before, limit);
  });

  app.get('/api/logs/:name/search', view, async (request): Promise<LogSearch> => {
    const { q } = z.object({ q: z.string().min(1).max(200) }).parse(request.query);
    return logFiles.search(nameParams.parse(request.params).name, q);
  });

  app.get('/api/logs/:name/download', view, async (request, reply) => {
    const { name } = nameParams.parse(request.params);
    return download(reply, name, 'text/plain; charset=utf-8', await logFiles.stream(name));
  });

  // --- Config --------------------------------------------------------------

  app.get('/api/config', config, async (): Promise<ConfigState> => store.load());

  app.put('/api/config/instance', config, async (request): Promise<ConfigState> => {
    const { revision, instance } = z.object({ revision: revisionField, instance: z.unknown() }).parse(request.body);
    const before = store.load().instance;
    const saved = store.saveInstance(instance, revision);
    if (START_SETTINGS.some((key) => !same(before[key], saved[key]))) restartNeeded();
    const change = instanceChange(before, saved);
    if (change) record('changed', change);
    return store.load();
  });

  app.put('/api/config/content', config, async (request): Promise<ConfigState> => {
    const { revision, content } = z.object({ revision: revisionField, content: z.unknown() }).parse(request.body);
    const before = store.load().content;
    const saved = store.saveContent(content, revision);
    if (!same(before, saved)) restartNeeded();
    const change = contentChange(before, saved);
    if (change) record('changed', change);
    return store.load();
  });

  app.get('/api/missions', config, async () => files.missions());

  /** A Workshop mod or collection link or id. */
  app.post('/api/mods/resolve', config, async (request): Promise<{ items: WorkshopItem[] }> => {
    const { input } = z.object({ input: z.string().trim().min(1).max(500) }).parse(request.body);
    return { items: await workshop.resolve(input) };
  });

  app.get('/api/workshop/search', config, async (request) => {
    const { q, page } = z
      .object({ q: z.string().trim().max(200).default(''), page: z.coerce.number().int().min(1).max(500).default(1) })
      .parse(request.query);
    return workshop.search(q, page);
  });

  // --- Config files --------------------------------------------------------

  app.get('/api/files', config, async () => files.list());

  app.get('/api/files/content', config, async (request) => ({ content: files.read(pathQuery.parse(request.query).path) }));

  /** XML and JSON that is not well-formed is refused with the problem, unless `force` saves it anyway. */
  app.put('/api/files/content', allow('config', FILE_BODY), async (request) => {
    const { content, force } = z.object({ content: z.string(), force: z.boolean().default(false) }).parse(request.body);
    const { path: file } = pathQuery.parse(request.query);
    const problem = force ? null : syntaxError(file, content);
    if (problem) {
      const where = problem.line === undefined ? '' : `Line ${problem.line}: `;
      throw new HttpError(422, `Invalid ${problem.kind}. ${where}${problem.message}`, { line: problem.line ?? null });
    }
    files.write(file, content);
    restartNeeded();
    record('changed', `File saved: ${file}`);
    return { ok: true };
  });

  app.delete('/api/files', config, async (request) => {
    const { path: file } = pathQuery.parse(request.query);
    files.remove(file);
    restartNeeded();
    record('changed', `File deleted: ${file}`);
    return { ok: true };
  });

  // --- Economy files and checks --------------------------------------------

  const economyFile = z.object({ folder: z.string().min(1), name: z.string().min(1) });

  app.get('/api/economy', config, async () => economy.overview());

  app.post('/api/economy/files', allow('config', FILE_BODY), async (request) => {
    const { folder, name, content } = economyFile.extend({ content: z.string() }).parse(request.body);
    const type = economy.addFile(folder, name, content);
    restartNeeded();
    record('changed', `Economy file added: ${folder}/${name}`);
    return { type };
  });

  /** Adds a file from a mod's Workshop download. */
  app.post('/api/economy/mods/:id/files', config, async (request) => {
    const { id } = z.object({ id: z.string() }).parse(request.params);
    const { path: file } = pathQuery.parse(request.body);
    const type = economy.addShipped(id, file);
    restartNeeded();
    const { mods, serverMods } = store.load().content;
    const mod = [...mods, ...serverMods].find((candidate) => candidate.id === id);
    record('changed', `Economy file added from ${mod?.title ?? mod?.name ?? id}: ${path.posix.basename(file)}`);
    return { type };
  });

  app.delete('/api/economy/files', config, async (request) => {
    const { folder, name } = economyFile.parse(request.query);
    economy.removeFile(folder, name);
    restartNeeded();
    record('changed', `Economy file removed: ${folder}/${name}`);
    return { ok: true };
  });

  /** Moves all files of a folder into a mod's folder. */
  app.post('/api/economy/folders/move', config, async (request) => {
    const { from, modId } = z.object({ from: z.string().min(1), modId: z.string().min(1) }).parse(request.body);
    const moved = economy.moveFolder(from, modId);
    restartNeeded();
    record('changed', `Economy folder ${from} moved to ${moved.folder}`);
    return moved;
  });

  app.get('/api/economy/vanilla', config, async () => economy.vanillaReport());

  app.post('/api/economy/vanilla', config, async () => {
    const added = economy.addMissingVanilla();
    restartNeeded();
    record('changed', `Vanilla types added: ${added.count} in ${added.file}`);
    return added;
  });

  app.get('/api/checks', view, async (): Promise<Checks> => ({ content: checkContent(files, store.load().content) }));

  // --- Crash reports -------------------------------------------------------

  app.get('/api/crashes/:name', data, async (request, reply) =>
    reply.type('text/markdown; charset=utf-8').send(crashes.read(nameParams.parse(request.params).name)),
  );

  app.get('/api/crashes/:name/download', data, async (request, reply) =>
    download(reply, crashes.fileOf(nameParams.parse(request.params).name), 'text/markdown; charset=utf-8'),
  );

  // --- Config packages -----------------------------------------------------

  app.get('/api/packages', data, async (): Promise<ConfigPackage[]> => packages.list());

  app.post('/api/packages', data, async (request): Promise<ConfigPackage> => {
    const { label } = z.object({ label: z.string().max(40).optional() }).parse(request.body ?? {});
    const created = await packages.create(label);
    record('changed', `Config package created: ${created.name}`);
    return created;
  });

  app.get('/api/packages/:name/download', data, async (request, reply) => download(reply, packages.fileOf(nameParams.parse(request.params).name)));

  app.delete('/api/packages/:name', data, async (request) => {
    const { name } = nameParams.parse(request.params);
    packages.remove(name);
    record('changed', `Config package deleted: ${name}`);
    return { ok: true };
  });

  app.get('/api/packages/staged', data, async () => ({ preview: packages.preview() }));

  /** Stages an uploaded package (raw archive body). */
  app.post('/api/packages/staged', data, async (request) => ({ preview: await packages.stageUpload(uploaded(request)) }));

  /** Stages a package from the local history. */
  app.post('/api/packages/:name/stage', data, async (request) => ({
    preview: await packages.stage(packages.fileOf(nameParams.parse(request.params).name)),
  }));

  app.get('/api/packages/staged/compare', data, async (request): Promise<FileComparison> => packages.compare(pathQuery.parse(request.query).path));

  /** Long-running when the game has to be restarted: the outcome shows up in the status. */
  app.post('/api/packages/staged/apply', data, async (request, reply) => {
    const selection: ApplyRequest = z.object({ profiles: z.array(z.string()), keepWorld: z.boolean() }).parse(request.body);
    maintenance.manual(() => packages.apply(selection, controller)).catch(() => {});
    return reply.status(202).send({ ok: true });
  });

  app.delete('/api/packages/staged', data, async () => {
    packages.discard();
    return { ok: true };
  });

  // --- World backups -------------------------------------------------------

  app.get('/api/backups', data, async (): Promise<Backup[]> => backups.list());

  /** Long-running: the outcome shows up in the status. */
  app.post('/api/backups', data, async (_request, reply) => {
    maintenance.manual(() => backups.backUp(controller)).catch(() => {});
    return reply.status(202).send({ ok: true });
  });

  app.post('/api/backups/upload', data, async (request): Promise<Backup> => {
    const backup = await backups.upload(uploaded(request));
    record('changed', `Backup uploaded: ${backup.name}`);
    return backup;
  });

  app.get('/api/backups/:name/download', data, async (request, reply) => download(reply, backups.fileOf(nameParams.parse(request.params).name)));

  /** Long-running: the outcome shows up in the status. */
  app.post('/api/backups/:name/restore', data, async (request, reply) => {
    const { name } = nameParams.parse(request.params);
    const { parts }: RestoreRequest = z.object({ parts: z.array(z.enum(BACKUP_PARTS)).min(1) }).parse(request.body);
    await backups.check(name, parts);
    maintenance.manual(() => backups.restore(name, parts, controller)).catch(() => {});
    return reply.status(202).send({ ok: true });
  });

  app.delete('/api/backups/:name', data, async (request) => {
    const { name } = nameParams.parse(request.params);
    backups.remove(name);
    record('changed', `Backup deleted: ${name}`);
    return { ok: true };
  });

  /** Long-running: the outcome shows up in the status. */
  app.post('/api/world/wipe', data, async (request, reply) => {
    const { scope } = z.object({ scope: z.enum(WIPE_SCOPES) }).parse(request.body);
    maintenance.manual(() => backups.wipe(scope, controller)).catch(() => {});
    return reply.status(202).send({ ok: true });
  });

  // --- UI ------------------------------------------------------------------

  if (fs.existsSync(options.uiDir)) {
    app.register(fastifyStatic, { root: options.uiDir, wildcard: false });
  }
  // Only a page address falls back to the app; a missing asset, any path with a file extension, is a 404.
  app.setNotFoundHandler((request, reply) => {
    const route = request.url.split('?')[0]!;
    if (request.method === 'GET' && !route.startsWith('/api/') && path.posix.extname(route) === '' && fs.existsSync(options.uiDir)) {
      return reply.sendFile('index.html');
    }
    return reply.status(404).send({ error: 'Not found' });
  });

  return app;
}
