import fs from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { HttpError } from '../errors.js';
import { MODULE_ROUTES } from '../modules/registry.js';
import { messageOf } from '../shared/format.js';
import { accessControl } from './access.js';
import { chatRoutes } from './chat.js';
import { configRoutes } from './config.js';
import { dataRoutes } from './data.js';
import { economyRoutes } from './economy.js';
import { lootRoutes } from './loot.js';
import { fileRoutes } from './files.js';
import { hookRoutes } from './hooks.js';
import { monitoringRoutes } from './monitoring.js';
import { playerRoutes } from './players.js';
import type { Routes, Services } from './routes.js';
import { securityHooks } from './security.js';
import { serverRoutes } from './server.js';
import { sessionRoutes } from './session.js';
import { userRoutes } from './users.js';

interface AppOptions extends Services {
  uiDir: string;
  /** TRUST_PROXY, see docs/deploying.md */
  trustProxy: boolean | number | string;
}

/** Default body limit: settings and small requests */
const BODY_LIMIT = 1024 * 1024;

/** Every route of the API, by subject. */
const ROUTES: Routes[] = [
  sessionRoutes,
  userRoutes,
  serverRoutes,
  monitoringRoutes,
  hookRoutes,
  playerRoutes,
  chatRoutes,
  configRoutes,
  fileRoutes,
  economyRoutes,
  lootRoutes,
  dataRoutes,
  ...MODULE_ROUTES,
];

/** The app: security headers, access control, error answers, the routes and the UI. */
export function buildApp(options: AppOptions): FastifyInstance {
  const { uiDir, trustProxy, ...services } = options;
  const app = Fastify({
    bodyLimit: BODY_LIMIT,
    // A number trusts that many proxies in front of the manager.
    trustProxy: typeof trustProxy === 'number' ? (_address: string, hop: number) => hop < trustProxy : trustProxy,
  });

  securityHooks(app);
  accessControl(app, services.auth);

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
    services.log.push('manager', `HTTP error in ${request.method} ${request.url.split('?')[0]}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    return reply.status(500).send({ error: 'Internal error, see the manager log' });
  });

  for (const routes of ROUTES) routes(app, services);

  // --- UI ------------------------------------------------------------------

  if (fs.existsSync(uiDir)) {
    app.register(fastifyStatic, { root: uiDir, wildcard: false });
  }
  // Only a page address falls back to the app; a missing asset, any path with a file extension, is a 404.
  app.setNotFoundHandler((request, reply) => {
    const route = request.url.split('?')[0]!;
    if (request.method === 'GET' && !route.startsWith('/api/') && path.posix.extname(route) === '' && fs.existsSync(uiDir)) {
      return reply.sendFile('index.html');
    }
    return reply.status(404).send({ error: 'Not found' });
  });

  return app;
}
