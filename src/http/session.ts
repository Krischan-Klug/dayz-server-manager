import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { instanceSchema } from '../config/schema.js';
import type { ConfigStore } from '../config/store.js';
import { HttpError, messageOf } from '../errors.js';
import type { SecretStore } from '../secrets.js';
import type { ServerController } from '../server/controller.js';
import type { Accounts, Session, SetupInfo } from '../shared/types.js';
import { steamAccountProblem, type SteamCmd } from '../steam/steamcmd.js';
import type { Workshop } from '../steam/workshop.js';
import { RateLimit, type Auth } from './auth.js';

export interface SessionOptions {
  auth: Auth;
  /** Always mark the session cookie Secure, not only when the proxy reports HTTPS */
  secureCookies: boolean;
  secrets: SecretStore;
  steam: Pick<SteamCmd, 'checkLogin' | 'installed'>;
  workshop: Pick<Workshop, 'checkKey'>;
  store: ConfigStore;
  server: Pick<ServerController, 'installed' | 'busy' | 'state' | 'markRestartNeeded'>;
  /** Starts the server as the Start button does, installing it first when needed */
  start: () => Promise<void>;
}

const PUBLIC_ROUTES = new Set(['/api/health', '/api/login', '/api/session']);
/** Open without a session while the setup is open: not set up yet and no UI_PASSWORD. */
const SETUP_ROUTES = new Set(['/api/setup', '/api/verify/steam', '/api/verify/api-key']);
/** Body limit of the routes that anyone may reach */
export const OPEN_BODY_LIMIT = 16 * 1024;
const open = { bodyLimit: OPEN_BODY_LIMIT };

const password = z.string().min(8, 'At least 8 characters');
const steamAccount = z
  .object({ username: z.string().trim().min(1), password: z.string().min(1) })
  .superRefine((account, context) => {
    const problem = steamAccountProblem(account);
    if (problem) context.addIssue({ code: 'custom', message: problem });
  });

const setupBody = z.object({
  uiPassword: password.optional(),
  steamUsername: z.string().trim(),
  steamPassword: z.string(),
  steamApiKey: z.string().trim(),
  adminPassword: z.string(),
  server: z.object({ name: z.string().trim().min(1), maxPlayers: z.number().int().min(1).max(127), password: z.string() }),
});

const accountsBody = z.object({
  steam: steamAccount.optional(),
  /** Empty removes it */
  steamApiKey: z.string().trim().optional(),
  /** Empty removes it */
  adminPassword: z.string().optional(),
  uiPassword: z.object({ current: z.string(), next: password }).optional(),
});

/** Runs a check of an account; its failure becomes a 422 with the reason Steam gave. */
async function verified(check: () => Promise<void>): Promise<void> {
  try {
    await check();
  } catch (error) {
    throw error instanceof HttpError ? error : new HttpError(422, messageOf(error));
  }
}

/**
 * Access control, login, the first-run setup and the accounts. Every API route needs a session,
 * except the public ones and, while the setup is open, the setup routes.
 */
export function sessionRoutes(app: FastifyInstance, options: SessionOptions): void {
  const { auth, secrets, steam, workshop, store, server } = options;
  const openAttempts = new RateLimit(20);
  const setupOpen = () => !secrets.isSetUp && !secrets.passwordFromEnv;
  const isSecure = (request: FastifyRequest) => options.secureCookies || request.headers['x-forwarded-proto'] === 'https';

  app.addHook('onRequest', async (request) => {
    const route = request.url.split('?')[0]!;
    if (!route.startsWith('/api/') || PUBLIC_ROUTES.has(route) || auth.verify(request.headers.cookie)) return;
    if (!SETUP_ROUTES.has(route) || !setupOpen()) throw new HttpError(401, 'Not signed in');
    // Anyone can reach these now; each of them can make the manager talk to Steam.
    if (request.method !== 'GET') openAttempts.take();
  });

  app.get('/api/session', async (request): Promise<Session> => ({
    authenticated: auth.verify(request.headers.cookie),
    setupRequired: !secrets.isSetUp,
    passwordFromEnv: secrets.passwordFromEnv,
  }));

  app.post('/api/login', open, async (request, reply) => {
    const { password: candidate } = z.object({ password: z.string() }).parse(request.body);
    const cookie = await auth.login(candidate, request.ip, isSecure(request));
    if (!cookie) throw new HttpError(401, 'Wrong password');
    return reply.header('set-cookie', cookie).send({ authenticated: true });
  });

  app.post('/api/logout', async (request, reply) =>
    reply.header('set-cookie', auth.logout(isSecure(request))).send({ authenticated: false }),
  );

  /** Ends every session, in every browser, this one included. */
  app.post('/api/logout/all', async (request, reply) => {
    auth.rotate();
    return reply.header('set-cookie', auth.logout(isSecure(request))).send({ authenticated: false });
  });

  // --- Setup ---------------------------------------------------------------

  app.get('/api/setup', async (): Promise<SetupInfo> => {
    const { name, maxPlayers, password: joinPassword } = store.load().instance;
    return { serverInstalled: server.installed, steamcmdInstalled: steam.installed, server: { name, maxPlayers, password: joinPassword } };
  });

  /** Signs in to Steam and nothing else. Installs SteamCMD first when it is missing. */
  app.post('/api/verify/steam', open, async (request) => {
    const account = steamAccount.parse(request.body);
    await verified(() => steam.checkLogin(account));
    return { ok: true };
  });

  /** One Workshop search with the key. */
  app.post('/api/verify/api-key', open, async (request) => {
    const { key } = z.object({ key: z.string().trim().min(1) }).parse(request.body);
    await verified(() => workshop.checkKey(key));
    return { ok: true };
  });

  /** Saves everything the wizard asked for, signs the user in and starts the server. */
  app.post('/api/setup', open, async (request, reply) => {
    if (secrets.isSetUp) throw new HttpError(409, 'The manager is already set up');
    const { uiPassword, server: settings, ...values } = setupBody.parse(request.body);
    if (Boolean(values.steamUsername) !== Boolean(values.steamPassword)) {
      throw new HttpError(400, 'Enter both the Steam account name and its password');
    }
    const problem = values.steamUsername && steamAccountProblem({ username: values.steamUsername, password: values.steamPassword });
    if (problem) throw new HttpError(400, problem);
    if (!values.steamUsername && !server.installed) throw new HttpError(400, 'A Steam account is needed to install the server');

    const instance = instanceSchema.parse({ ...store.load().instance, ...settings });
    await secrets.setUp(values, uiPassword);
    store.saveInstance(instance);
    // Long-running: the Overview shows the progress.
    if (!server.busy && server.state === 'stopped') options.start().catch(() => {});
    return reply.header('set-cookie', auth.issue(isSecure(request))).send({ authenticated: true });
  });

  // --- Accounts ------------------------------------------------------------

  app.get('/api/accounts', async (): Promise<Accounts> => secrets.summary());

  /** Checks what it is given the same way the wizard does, then saves it. */
  app.put('/api/accounts', async (request, reply) => {
    const { steam: account, steamApiKey, adminPassword, uiPassword } = accountsBody.parse(request.body);
    if (uiPassword && secrets.passwordFromEnv) throw new HttpError(409, 'The password is set by UI_PASSWORD in the environment');
    if (uiPassword && !(await auth.check(uiPassword.current, request.ip))) throw new HttpError(403, 'The current password is wrong');
    if (account) await verified(() => steam.checkLogin(account));
    if (steamApiKey) await verified(() => workshop.checkKey(steamApiKey));

    // The in-game admin password is written into serverDZ.cfg at the start.
    const adminChanged = adminPassword !== undefined && adminPassword !== secrets.values.adminPassword;
    await secrets.update({ steamUsername: account?.username, steamPassword: account?.password, steamApiKey, adminPassword }, uiPassword?.next);
    if (adminChanged) server.markRestartNeeded();
    // A new password ends every session, this one gets a new one.
    if (uiPassword) {
      auth.rotate();
      reply.header('set-cookie', auth.issue(isSecure(request)));
    }
    return reply.send(secrets.summary());
  });
}
