import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { isDeepStrictEqual } from 'node:util';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z, ZodError } from 'zod';
import type { Backups } from '../backups.js';
import { syntaxError } from '../checks/syntax.js';
import type { ConfigFiles } from '../config/files.js';
import type { ConfigStore } from '../config/store.js';
import type { CrashReports } from '../crashes.js';
import type { Economy } from '../economy/economy.js';
import { HttpError } from '../errors.js';
import type { EventLog } from '../events.js';
import type { Hooks } from '../hooks/hooks.js';
import type { LogFiles } from '../logfiles.js';
import type { LogBus } from '../logs.js';
import type { Maintenance } from '../maintenance/maintenance.js';
import type { Metrics } from '../metrics.js';
import type { Packages } from '../packages.js';
import type { SecretStore } from '../secrets.js';
import type { ServerController } from '../server/controller.js';
import { EVENT_GROUPS, EVENT_HISTORY } from '../shared/events.js';
import { messageOf, plural } from '../shared/format.js';
import { RESTART_PLAN_MINUTES, WORKSHOP_MAX_PAGE } from '../shared/limits.js';
import {
  BACKUP_PARTS,
  METRIC_RANGES,
  WIPE_SCOPES,
  type ApplyRequest,
  type Backup,
  type ConfigCheck,
  type ConfigPackage,
  type ConfigState,
  type EconomyFileAdded,
  type EconomyFolderMoved,
  type FileComparison,
  type FileSaved,
  type FileText,
  type LogChunk,
  type LogEntry,
  type LogFile,
  type LogSearch,
  type Metrics as MetricsView,
  type PlannedRestart,
  type RconAnswer,
  type ResolvedMods,
  type RestoreRequest,
  type ServerAction,
  type StagedPackage,
  type Status,
  type VanillaAdded,
} from '../shared/types.js';
import type { SteamCmd } from '../steam/steamcmd.js';
import type { Workshop } from '../steam/workshop.js';
import type { UserStore } from '../users.js';
import { accessControl, allow } from './access.js';
import type { Auth } from './auth.js';
import { contentChange, instanceChange, rconText } from './changes.js';
import { hookRoutes } from './hooks.js';
import { nameParams } from './params.js';
import { playerRoutes, type PlayerOptions } from './players.js';
import { securityHooks } from './security.js';
import { sessionRoutes } from './session.js';
import { userRoutes } from './users.js';

interface AppOptions {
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
  /** The manager's version, from package.json */
  version: string;
  /** ALLOW_PRIVATE_HOOKS, see docs/hooks.md */
  allowPrivateHooks: boolean;
}

const SSE_HEARTBEAT_MS = 25_000;
/** Default body limit: settings and small requests */
const BODY_LIMIT = 1024 * 1024;
/** Routes that carry a whole config file: room for the largest editable one, JSON-encoded */
const FILE_BODY = { bodyLimit: 16 * 1024 * 1024 };

const pathQuery = z.object({ path: z.string().min(1) });
const text = z.string().trim().min(1).max(500);
/** The config revision a save is based on */
const revisionField = z.string().min(1);
const applyRequest = z.object({ profiles: z.array(z.string()), keepWorld: z.boolean() }) satisfies z.ZodType<ApplyRequest>;
const restoreRequest = z.object({ parts: z.array(z.enum(BACKUP_PARTS)).min(1) }) satisfies z.ZodType<RestoreRequest>;

/** Instance settings a start writes into serverDZ.cfg or the launch arguments. */
const START_SETTINGS = ['name', 'maxPlayers', 'password', 'launchArgs'] as const;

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

export function buildApp(options: AppOptions): FastifyInstance {
  const { store, files, economy, packages, controller, maintenance, workshop, events, backups, crashes, log, logFiles, metrics, trustProxy, users, secrets } =
    options;
  const { record } = events;
  const app = Fastify({
    bodyLimit: BODY_LIMIT,
    // A number trusts that many proxies in front of the manager.
    trustProxy: typeof trustProxy === 'number' ? (_address: string, hop: number) => hop < trustProxy : trustProxy,
  });

  securityHooks(app);
  accessControl(app, options.auth);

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

  /**
   * Answers a request for an operation by hand that has begun. Every such route has one shape: it
   * checks the request first, which refuses with its 4xx while nothing has changed; only then the
   * operation begins (`maintenance.manual`, with the last refusal: 409 while another one runs),
   * and from there it runs on its own: 202 at once, the outcome shows in the status, the log and
   * the history. What only the running operation finds out (nothing to back up yet, a server
   * container that does not answer) is such an outcome, not a refusal.
   */
  const detached = (reply: FastifyReply, operation: Promise<void>) => {
    operation.catch(() => {});
    return reply.status(202).send({ ok: true });
  };

  // --- Session, setup, accounts and users -----------------------------------

  sessionRoutes(app, {
    auth: options.auth,
    users,
    secureCookies: options.secureCookies,
    secrets,
    steam: options.steam,
    workshop,
    server: controller,
    record,
    version: options.version,
  });
  userRoutes(app, users, record);

  app.get('/api/health', allow('public'), async () => ({ ok: true }));

  // --- Server --------------------------------------------------------------

  app.get('/api/status', allow('view'), async (): Promise<Status> => {
    const { instance, content } = store.load();
    return { name: instance.name, maxPlayers: instance.maxPlayers, mission: content.mission, ...controller.status(), ...maintenance.status() };
  });

  app.post('/api/server/:action', allow('server'), async (request, reply) => {
    const { action } = z.object({ action: z.enum(['start', 'stop', 'restart'] satisfies ServerAction[]) }).parse(request.params);
    return detached(reply, maintenance.act(action));
  });

  app.post('/api/restart/plan', allow('server'), async (request): Promise<PlannedRestart> => {
    const { minutes } = z.object({ minutes: z.number().int().min(RESTART_PLAN_MINUTES.min).max(RESTART_PLAN_MINUTES.max) }).parse(request.body);
    const restart = maintenance.planManual(minutes);
    record('changed', `Restart planned in ${plural(minutes, 'minute')}`);
    return { restart };
  });

  app.delete('/api/restart/plan', allow('server'), async () => {
    await maintenance.cancel();
    record('changed', 'Planned restart cancelled');
    return { ok: true };
  });

  app.post('/api/updates/check', allow('server'), async () => maintenance.checkUpdates());

  app.post('/api/updates/apply', allow('server'), async () => {
    const updates = maintenance.applyUpdates();
    record('changed', 'Restart planned for the available updates');
    return updates;
  });

  app.get('/api/events', allow('view'), async (request) => {
    const { limit, group } = z
      .object({ limit: z.coerce.number().int().min(1).max(EVENT_HISTORY).default(50), group: z.enum(EVENT_GROUPS).optional() })
      .parse(request.query);
    // A crash keeps its report only while the report is kept.
    return events.list(limit, group).map(({ report, ...event }) => (report && crashes.has(report) ? { ...event, report } : event));
  });

  hookRoutes(app, options.hooks, record, options.allowPrivateHooks);

  app.post('/api/rcon', allow('server'), async (request): Promise<RconAnswer> => {
    const { command } = z.object({ command: text }).parse(request.body);
    const response = await controller.command(command);
    record('changed', rconText(command));
    return { response };
  });

  playerRoutes(app, { ...options.players, command: (command) => controller.command(command), store, restartNeeded, record });

  app.get('/api/metrics', allow('view'), async (request): Promise<MetricsView> => {
    const { range } = z.object({ range: z.enum(METRIC_RANGES).default('1h') }).parse(request.query);
    return metrics.query(range);
  });

  // --- Logs ----------------------------------------------------------------

  /** The manager's log and the game's output as Server-Sent Events: the retained lines first, then live. */
  app.get('/api/logs/live', allow('view'), (request, reply) => {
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
  app.get('/api/logs', allow('view'), async (): Promise<LogFile[]> => logFiles.list());

  /** Whole lines ending at byte `before`, the end of the file without it. */
  app.get('/api/logs/:name', allow('view'), async (request): Promise<LogChunk> => {
    const { before, limit } = logRange.parse(request.query);
    return logFiles.read(nameParams.parse(request.params).name, before, limit);
  });

  app.get('/api/logs/:name/search', allow('view'), async (request): Promise<LogSearch> => {
    const { q } = z.object({ q: z.string().min(1).max(200) }).parse(request.query);
    return logFiles.search(nameParams.parse(request.params).name, q);
  });

  app.get('/api/logs/:name/download', allow('view'), async (request, reply) => {
    const { name } = nameParams.parse(request.params);
    return download(reply, name, 'text/plain; charset=utf-8', await logFiles.stream(name));
  });

  // --- Config --------------------------------------------------------------

  // Not the last valid version the rest of the manager goes on with: a file broken on disk is named here.
  app.get('/api/config', allow('config'), async (): Promise<ConfigState> => store.loadExact());

  app.put('/api/config/instance', allow('config'), async (request): Promise<ConfigState> => {
    const { revision, instance } = z.object({ revision: revisionField, instance: z.unknown() }).parse(request.body);
    const before = store.load().instance;
    const saved = store.saveInstance(instance, revision);
    if (START_SETTINGS.some((key) => !isDeepStrictEqual(before[key], saved[key]))) restartNeeded();
    const change = instanceChange(before, saved);
    if (change) record('changed', change);
    return store.load();
  });

  app.put('/api/config/content', allow('config'), async (request): Promise<ConfigState> => {
    const { revision, content } = z.object({ revision: revisionField, content: z.unknown() }).parse(request.body);
    const before = store.load().content;
    const saved = store.saveContent(content, revision);
    if (!isDeepStrictEqual(before, saved)) restartNeeded();
    const change = contentChange(before, saved);
    if (change) record('changed', change);
    return store.load();
  });

  app.get('/api/missions', allow('config'), async () => files.missions());

  /** A Workshop mod or collection link or id. */
  app.post('/api/mods/resolve', allow('config'), async (request): Promise<ResolvedMods> => {
    const { input } = z.object({ input: text }).parse(request.body);
    return { items: await workshop.resolve(input) };
  });

  app.get('/api/workshop/search', allow('config'), async (request) => {
    const { q, page } = z
      .object({ q: z.string().trim().max(200).default(''), page: z.coerce.number().int().min(1).max(WORKSHOP_MAX_PAGE).default(1) })
      .parse(request.query);
    return workshop.search(q, page);
  });

  // --- Config files --------------------------------------------------------

  app.get('/api/files', allow('config'), async () => files.list());

  app.get('/api/files/content', allow('config'), async (request): Promise<FileText> => files.read(pathQuery.parse(request.query).path));

  /**
   * Saves the revision the editor loaded, or creates a new file with `revision: null`; a file
   * changed on the server meanwhile is refused with `stale`. XML and JSON that is not well-formed
   * is refused with the problem, unless `force` saves it anyway.
   */
  app.put('/api/files/content', allow('config', FILE_BODY), async (request): Promise<FileSaved & { ok: true }> => {
    const { path: file, content, revision, force } = z
      .object({ path: z.string().min(1), content: z.string(), revision: z.string().min(1).nullable(), force: z.boolean().default(false) })
      .parse(request.body);
    const problem = force ? null : syntaxError(file, content);
    if (problem) {
      const where = problem.line === undefined ? '' : `Line ${problem.line}: `;
      throw new HttpError(422, `Invalid ${problem.kind}. ${where}${problem.message}`, { line: problem.line ?? null });
    }
    const saved = files.write(file, content, revision);
    restartNeeded();
    record('changed', `File ${revision === null ? 'created' : 'saved'}: ${file}`);
    return { ok: true, revision: saved };
  });

  app.delete('/api/files', allow('config'), async (request) => {
    const { path: file } = pathQuery.parse(request.query);
    files.remove(file);
    restartNeeded();
    record('changed', `File deleted: ${file}`);
    return { ok: true };
  });

  // --- Economy files and checks --------------------------------------------

  const economyFile = z.object({ folder: z.string().min(1), name: z.string().min(1) });
  /** Where files go: a mod of the mod list by its id, or misc for null */
  const economyTarget = z.object({ modId: z.string().min(1).nullable() });

  app.get('/api/economy', allow('config'), async () => economy.overview());

  app.post('/api/economy/files', allow('config', FILE_BODY), async (request): Promise<EconomyFileAdded> => {
    const { modId, name, content } = economyTarget.extend({ name: z.string().min(1), content: z.string() }).parse(request.body);
    const { type, folder } = economy.addFile(modId, name, content);
    restartNeeded();
    record('changed', `Economy file added: ${folder}/${name}`);
    return { type };
  });

  /** Adds a file from a mod's Workshop download. */
  app.post('/api/economy/mods/:id/files', allow('config'), async (request): Promise<EconomyFileAdded> => {
    const { id } = z.object({ id: z.string() }).parse(request.params);
    const { path: file } = pathQuery.parse(request.body);
    const { type, title } = economy.addShipped(id, file);
    restartNeeded();
    record('changed', `Economy file added from ${title}: ${path.posix.basename(file)}`);
    return { type };
  });

  app.delete('/api/economy/files', allow('config'), async (request) => {
    const { folder, name } = economyFile.parse(request.query);
    economy.removeFile(folder, name);
    restartNeeded();
    record('changed', `Economy file removed: ${folder}/${name}`);
    return { ok: true };
  });

  /** Moves all files of a folder into a mod's folder or into misc. */
  app.post('/api/economy/folders/move', allow('config'), async (request): Promise<EconomyFolderMoved> => {
    const { from, modId } = economyTarget.extend({ from: z.string().min(1) }).parse(request.body);
    const moved = economy.moveFolder(from, modId);
    restartNeeded();
    record('changed', `Economy folder ${from} moved to ${moved.folder}`);
    return moved;
  });

  app.post('/api/economy/vanilla', allow('config'), async (): Promise<VanillaAdded> => {
    const added = economy.addMissingVanilla();
    restartNeeded();
    record('changed', `Vanilla types added: ${added.count} in ${added.file}`);
    return added;
  });

  app.get('/api/checks', allow('view'), async (): Promise<ConfigCheck> => controller.configCheck());

  // --- Crash reports -------------------------------------------------------

  app.get('/api/crashes/:name', allow('data'), async (request, reply) =>
    reply.type('text/markdown; charset=utf-8').send(crashes.read(nameParams.parse(request.params).name)),
  );

  app.get('/api/crashes/:name/download', allow('data'), async (request, reply) =>
    download(reply, crashes.fileOf(nameParams.parse(request.params).name), 'text/markdown; charset=utf-8'),
  );

  // --- Config packages -----------------------------------------------------

  app.get('/api/packages', allow('data'), async (): Promise<ConfigPackage[]> => packages.list());

  app.post('/api/packages', allow('data'), async (request): Promise<ConfigPackage> => {
    const { label } = z.object({ label: z.string().max(40).optional() }).parse(request.body ?? {});
    const created = await packages.create(label);
    record('changed', `Config package created: ${created.name}`);
    return created;
  });

  app.get('/api/packages/:name/download', allow('data'), async (request, reply) => download(reply, packages.fileOf(nameParams.parse(request.params).name)));

  app.delete('/api/packages/:name', allow('data'), async (request) => {
    const { name } = nameParams.parse(request.params);
    packages.remove(name);
    record('changed', `Config package deleted: ${name}`);
    return { ok: true };
  });

  app.get('/api/packages/staged', allow('data'), async (): Promise<StagedPackage> => ({ preview: packages.preview() }));

  /** Stages an uploaded package (raw archive body). */
  app.post('/api/packages/staged', allow('data'), async (request): Promise<StagedPackage> => ({ preview: await packages.stageUpload(uploaded(request)) }));

  /** Stages a package from the local history. */
  app.post('/api/packages/:name/stage', allow('data'), async (request): Promise<StagedPackage> => ({
    preview: await packages.stage(packages.fileOf(nameParams.parse(request.params).name)),
  }));

  app.get('/api/packages/staged/compare', allow('data'), async (request): Promise<FileComparison> => packages.compare(pathQuery.parse(request.query).path));

  app.post('/api/packages/staged/apply', allow('data'), async (request, reply) => {
    const selection = applyRequest.parse(request.body);
    packages.check(selection);
    return detached(reply, maintenance.manual(() => packages.apply(selection, controller)));
  });

  app.delete('/api/packages/staged', allow('data'), async () => {
    packages.discard();
    return { ok: true };
  });

  // --- World backups -------------------------------------------------------

  app.get('/api/backups', allow('data'), async (): Promise<Backup[]> => backups.list());

  app.post('/api/backups', allow('data'), async (_request, reply) => detached(reply, maintenance.manual(() => backups.backUp(controller))));

  app.post('/api/backups/upload', allow('data'), async (request): Promise<Backup> => {
    const backup = await backups.upload(uploaded(request));
    record('changed', `Backup uploaded: ${backup.name}`);
    return backup;
  });

  app.get('/api/backups/:name/download', allow('data'), async (request, reply) => download(reply, backups.fileOf(nameParams.parse(request.params).name)));

  app.post('/api/backups/:name/restore', allow('data'), async (request, reply) => {
    const { name } = nameParams.parse(request.params);
    const { parts } = restoreRequest.parse(request.body);
    await backups.check(name, parts);
    return detached(reply, maintenance.manual(() => backups.restore(name, parts, controller)));
  });

  app.delete('/api/backups/:name', allow('data'), async (request) => {
    const { name } = nameParams.parse(request.params);
    backups.remove(name);
    record('changed', `Backup deleted: ${name}`);
    return { ok: true };
  });

  app.post('/api/world/wipe', allow('data'), async (request, reply) => {
    const { scope } = z.object({ scope: z.enum(WIPE_SCOPES) }).parse(request.body);
    return detached(reply, maintenance.manual(() => backups.wipe(scope, controller)));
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
