import fs from 'node:fs';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import { z, ZodError } from 'zod';
import type { ArchiveDir } from '../archives.js';
import type { Backups } from '../backups.js';
import { checkContent } from '../checks/content.js';
import { latestLogReport } from '../checks/log.js';
import type { ConfigFiles } from '../config/files.js';
import type { ConfigStore } from '../config/store.js';
import type { Economy } from '../economy/economy.js';
import { HttpError, messageOf } from '../errors.js';
import type { EventLog } from '../events.js';
import type { LogBus } from '../logs.js';
import type { Maintenance } from '../maintenance/maintenance.js';
import type { DiscordNotifier } from '../notify.js';
import type { Packages } from '../packages.js';
import type { SecretStore } from '../secrets.js';
import type { ServerController } from '../server/controller.js';
import type { Checks, LogEntry, ServerAction, Status, WorkshopItem } from '../shared/types.js';
import type { SteamCmd } from '../steam/steamcmd.js';
import type { Workshop } from '../steam/workshop.js';
import type { Auth } from './auth.js';
import { sessionRoutes } from './session.js';

export interface AppOptions {
  uiDir: string;
  auth: Auth;
  secrets: SecretStore;
  /** Where the game writes its logs */
  profilesDir: string;
  store: ConfigStore;
  files: ConfigFiles;
  economy: Economy;
  packages: Packages;
  controller: ServerController;
  maintenance: Maintenance;
  steam: Pick<SteamCmd, 'checkLogin' | 'installed'>;
  workshop: Workshop;
  events: EventLog;
  notifier: DiscordNotifier;
  backups: Backups;
  log: LogBus;
}

const SSE_HEARTBEAT_MS = 25_000;
const MAX_PACKAGE_BYTES = 512 * 1024 * 1024;

const pathQuery = z.object({ path: z.string().min(1) });
const nameParams = z.object({ name: z.string() });
const text = z.string().trim().min(1).max(500);

/** Instance settings a start writes into serverDZ.cfg or the launch arguments. */
const START_SETTINGS = ['name', 'maxPlayers', 'password', 'launchArgs'] as const;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const download = (reply: FastifyReply, archives: ArchiveDir, name: string) =>
  reply
    .header('content-type', 'application/gzip')
    .header('content-disposition', `attachment; filename="${name}"`)
    .send(fs.createReadStream(archives.fileOf(name)));

export function buildApp(options: AppOptions): FastifyInstance {
  const { store, files, economy, packages, controller, maintenance, workshop, events, notifier, backups, log } = options;
  // Room for the largest editable file once it is JSON-encoded.
  const app = Fastify({ bodyLimit: 16 * 1024 * 1024 });

  // Uploaded config packages arrive as the raw archive.
  app.addContentTypeParser('application/gzip', { parseAs: 'buffer' }, (_request, body, done) => done(null, body));

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof HttpError) return reply.status(error.status).send({ error: error.message });
    if (error instanceof ZodError) {
      const issue = error.issues[0];
      return reply.status(400).send({ error: `${issue?.path.join('.') || 'input'}: ${issue?.message}` });
    }
    log.push('manager', `HTTP error: ${messageOf(error)}`);
    return reply.status(500).send({ error: messageOf(error) });
  });

  const requireStopped = () => {
    if (controller.busy || controller.state !== 'stopped') throw new HttpError(409, 'The server must be stopped for this');
  };

  /** Every write the next start applies goes through here. */
  const restartNeeded = () => controller.markRestartNeeded();

  // --- Session, setup and accounts ------------------------------------------

  sessionRoutes(app, {
    auth: options.auth,
    secrets: options.secrets,
    steam: options.steam,
    workshop,
    store,
    server: controller,
    start: () => maintenance.act('start'),
  });

  app.get('/api/health', async () => ({ ok: true }));

  // --- Server --------------------------------------------------------------

  app.get('/api/status', async (): Promise<Status> => ({ ...controller.status(), ...maintenance.status() }));

  app.post('/api/server/:action', async (request, reply) => {
    const { action } = z.object({ action: z.enum(['start', 'stop', 'restart'] satisfies ServerAction[]) }).parse(request.params);
    if (controller.busy) throw new HttpError(409, 'Another operation is in progress');

    // Long-running: the outcome shows up in the status and the log, not in this response.
    maintenance.act(action).catch(() => {});
    return reply.status(202).send({ ok: true });
  });

  app.post('/api/restart/plan', async (request) => {
    const { minutes } = z.object({ minutes: z.number().int().min(1).max(24 * 60) }).parse(request.body);
    return { restart: maintenance.planManual(minutes) };
  });

  app.delete('/api/restart/plan', async () => {
    await maintenance.cancel();
    return { ok: true };
  });

  app.post('/api/updates/check', async () => maintenance.checkUpdates());

  app.post('/api/updates/apply', async () => ({ restart: maintenance.applyUpdates() }));

  app.get('/api/events', async (request) => {
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(500).default(50) }).parse(request.query);
    return events.list(limit);
  });

  app.post('/api/notifications/test', async () => {
    try {
      await notifier.test();
      return { ok: true, error: null };
    } catch (error) {
      return { ok: false, error: messageOf(error) };
    }
  });

  app.post('/api/rcon', async (request) => {
    const { command } = z.object({ command: text }).parse(request.body);
    return { response: await controller.command(command) };
  });

  app.post('/api/say', async (request) => {
    const { message } = z.object({ message: text }).parse(request.body);
    await controller.command(`say -1 ${message}`);
    return { ok: true };
  });

  app.post('/api/players/:id/kick', async (request) => {
    const { id } = z.object({ id: z.coerce.number().int().min(0) }).parse(request.params);
    const { reason } = z.object({ reason: z.string().trim().max(200).default('') }).parse(request.body ?? {});
    await controller.command(`kick ${id} ${reason}`.trim());
    return { ok: true };
  });

  app.get('/api/logs', (request, reply) => {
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

  // --- Config --------------------------------------------------------------

  app.get('/api/config', async () => store.load());

  app.put('/api/config/instance', async (request) => {
    const before = store.load().instance;
    const saved = store.saveInstance(request.body);
    if (START_SETTINGS.some((key) => !same(before[key], saved[key]))) restartNeeded();
    return store.load();
  });

  app.put('/api/config/content', async (request) => {
    const before = store.load().content;
    if (!same(before, store.saveContent(request.body))) restartNeeded();
    return store.load();
  });

  app.get('/api/missions', async () => files.missions());

  /** A Workshop mod or collection link or id. */
  app.post('/api/mods/resolve', async (request): Promise<{ items: WorkshopItem[] }> => {
    const { input } = z.object({ input: z.string().trim().min(1).max(500) }).parse(request.body);
    return { items: await workshop.resolve(input) };
  });

  app.get('/api/workshop/search', async (request) => {
    const { q, page } = z
      .object({ q: z.string().trim().max(200).default(''), page: z.coerce.number().int().min(1).max(500).default(1) })
      .parse(request.query);
    return workshop.search(q, page);
  });

  // --- Config files --------------------------------------------------------

  app.get('/api/files', async () => files.list());

  app.get('/api/files/content', async (request) => ({ content: files.read(pathQuery.parse(request.query).path) }));

  app.put('/api/files/content', async (request) => {
    const { content } = z.object({ content: z.string() }).parse(request.body);
    files.write(pathQuery.parse(request.query).path, content);
    restartNeeded();
    return { ok: true };
  });

  app.delete('/api/files', async (request) => {
    files.remove(pathQuery.parse(request.query).path);
    restartNeeded();
    return { ok: true };
  });

  // --- Economy files and checks --------------------------------------------

  const economyFile = z.object({ folder: z.string().min(1), name: z.string().min(1) });

  app.get('/api/economy', async () => economy.overview());

  app.post('/api/economy/files', async (request) => {
    const { folder, name, content } = economyFile.extend({ content: z.string() }).parse(request.body);
    const type = economy.addFile(folder, name, content);
    restartNeeded();
    return { type };
  });

  /** Adds a file from a mod's Workshop download. */
  app.post('/api/economy/mods/:id/files', async (request) => {
    const { id } = z.object({ id: z.string() }).parse(request.params);
    const type = economy.addShipped(id, pathQuery.parse(request.body).path);
    restartNeeded();
    return { type };
  });

  app.delete('/api/economy/files', async (request) => {
    const { folder, name } = economyFile.parse(request.query);
    economy.removeFile(folder, name);
    restartNeeded();
    return { ok: true };
  });

  /** Moves all files of a folder into a mod's folder. */
  app.post('/api/economy/folders/move', async (request) => {
    const { from, modId } = z.object({ from: z.string().min(1), modId: z.string().min(1) }).parse(request.body);
    const moved = economy.moveFolder(from, modId);
    restartNeeded();
    return moved;
  });

  app.get('/api/economy/vanilla', async () => economy.vanillaReport());

  app.post('/api/economy/vanilla', async () => {
    const added = economy.addMissingVanilla();
    restartNeeded();
    return added;
  });

  app.get('/api/checks', async (): Promise<Checks> => ({
    content: checkContent(files, store.load().content),
    log: latestLogReport(options.profilesDir),
  }));

  // --- Config packages -----------------------------------------------------

  app.get('/api/packages', async () => packages.archives.list());

  app.post('/api/packages', async (request) => {
    const { label } = z.object({ label: z.string().max(40).optional() }).parse(request.body ?? {});
    return packages.create(label);
  });

  app.get('/api/packages/:name/download', async (request, reply) =>
    download(reply, packages.archives, nameParams.parse(request.params).name),
  );

  app.delete('/api/packages/:name', async (request) => {
    packages.archives.remove(nameParams.parse(request.params).name);
    return { ok: true };
  });

  app.get('/api/packages/staged', async () => ({ diff: packages.staged() }));

  /** Stage an uploaded package (raw archive body). */
  app.post('/api/packages/staged', { bodyLimit: MAX_PACKAGE_BYTES }, async (request) => {
    if (!Buffer.isBuffer(request.body)) throw new HttpError(400, 'Package is missing');
    return { diff: await packages.stageUpload(request.body) };
  });

  /** Stage a package from the local history. */
  app.post('/api/packages/:name/stage', async (request) => ({
    diff: await packages.stage(packages.archives.fileOf(nameParams.parse(request.params).name)),
  }));

  app.post('/api/packages/staged/apply', async () => {
    await packages.apply();
    restartNeeded();
    events.record('imported', 'Config package imported, effective from the next start');
    return { ok: true };
  });

  app.delete('/api/packages/staged', async () => {
    packages.discard();
    return { ok: true };
  });

  // --- World backups -------------------------------------------------------

  app.get('/api/backups', async () => backups.archives.list());

  app.post('/api/backups', async () => {
    const { instance, content } = store.load();
    return backups.create(content.mission, instance.backup.keep);
  });

  app.get('/api/backups/:name/download', async (request, reply) =>
    download(reply, backups.archives, nameParams.parse(request.params).name),
  );

  app.post('/api/backups/:name/restore', async (request) => {
    const { name } = nameParams.parse(request.params);
    requireStopped();
    await backups.restore(name, store.load().content.mission);
    log.push('manager', `Backup restored: ${name}`);
    return { ok: true };
  });

  app.delete('/api/backups/:name', async (request) => {
    backups.archives.remove(nameParams.parse(request.params).name);
    return { ok: true };
  });

  // --- UI ------------------------------------------------------------------

  if (fs.existsSync(options.uiDir)) {
    app.register(fastifyStatic, { root: options.uiDir, wildcard: false });
  }
  app.setNotFoundHandler((request, reply) => {
    if (request.method === 'GET' && !request.url.startsWith('/api/') && fs.existsSync(options.uiDir)) {
      return reply.sendFile('index.html');
    }
    return reply.status(404).send({ error: 'Not found' });
  });

  return app;
}
