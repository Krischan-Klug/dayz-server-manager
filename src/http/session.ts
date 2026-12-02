import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { actingAs } from '../actor.js';
import { instanceSchema } from '../config/schema.js';
import type { ConfigStore } from '../config/store.js';
import { HttpError } from '../errors.js';
import type { RecordEvent } from '../events.js';
import type { SecretStore } from '../secrets.js';
import type { ServerController } from '../server/controller.js';
import { messageOf } from '../shared/format.js';
import type { Accounts, AccountsUpdate, LoginRequest, PasswordChange, Session, SetupInfo, SetupRequest } from '../shared/types.js';
import { steamAccountProblem, type SteamCmd } from '../steam/steamcmd.js';
import type { Workshop } from '../steam/workshop.js';
import type { UserStore } from '../users.js';
import { allow, sessionUser, signedIn } from './access.js';
import type { Auth } from './auth.js';

interface SessionOptions {
  auth: Auth;
  users: UserStore;
  /** Always mark the session cookie Secure, not only when the proxy reports HTTPS */
  secureCookies: boolean;
  secrets: SecretStore;
  steam: Pick<SteamCmd, 'checkLogin' | 'installed'>;
  workshop: Pick<Workshop, 'checkKey'>;
  store: ConfigStore;
  server: Pick<ServerController, 'installed' | 'busy' | 'state' | 'markRestartNeeded'>;
  /** Starts the server as the Start button does, installing it first when needed */
  start: () => Promise<void>;
  /** For changes of the own password and the accounts; never with a value */
  record: RecordEvent;
  /** The manager's version, from package.json */
  version: string;
}

/** Body limit of the routes that anyone may reach */
const OPEN_BODY_LIMIT = 16 * 1024;
const open = { bodyLimit: OPEN_BODY_LIMIT };

/** The setup code; only checked while the setup is open to anyone */
const setupCode = z.string().max(100).optional();

const steamAccount = z
  .object({ username: z.string().trim().min(1), password: z.string().min(1) })
  .superRefine((account, context) => {
    const problem = steamAccountProblem(account);
    if (problem) context.addIssue({ code: 'custom', message: problem });
  });

const loginRequest = z.object({ name: z.string(), password: z.string() }) satisfies z.ZodType<LoginRequest>;
const passwordChange = z.object({ current: z.string(), next: z.string() }) satisfies z.ZodType<PasswordChange>;

const setupRequest = z.object({
  code: setupCode,
  owner: z.object({ name: z.string(), password: z.string() }).optional(),
  steamUsername: z.string().trim(),
  steamPassword: z.string(),
  steamApiKey: z.string().trim(),
  adminPassword: z.string(),
  server: z.object({ name: z.string().trim().min(1), maxPlayers: instanceSchema.shape.maxPlayers, password: z.string() }),
}) satisfies z.ZodType<SetupRequest>;

/** The accounts as the history names them, never with a value. */
const ACCOUNT_NAMES = { steamUsername: 'Steam account', steamApiKey: 'Steam Web API key', adminPassword: 'admin password' } as const;

const accountsUpdate = z.object({
  steam: steamAccount.optional(),
  /** Empty removes it */
  steamApiKey: z.string().trim().optional(),
  /** Empty removes it */
  adminPassword: z.string().optional(),
}) satisfies z.ZodType<AccountsUpdate>;

/** Runs a check of an account; its failure becomes a 422 with the reason Steam gave. */
async function verified(check: () => Promise<void>): Promise<void> {
  try {
    await check();
  } catch (error) {
    throw error instanceof HttpError ? error : new HttpError(422, messageOf(error));
  }
}

/** Login and logout, the signed-in user's password, the first-run setup and the accounts. */
export function sessionRoutes(app: FastifyInstance, options: SessionOptions): void {
  const { auth, users, secrets, steam, workshop, store, server } = options;
  const isSecure = (request: FastifyRequest) => options.secureCookies || request.headers['x-forwarded-proto'] === 'https';

  app.get('/api/session', allow('public'), async (request): Promise<Session> => ({
    user: request.user && sessionUser(request.user),
    setupRequired: !secrets.isSetUp,
    builtInOwner: users.hasBuiltIn,
    version: options.version,
  }));

  app.post('/api/login', allow('public', open), async (request, reply) => {
    const { name, password } = loginRequest.parse(request.body);
    const user = await auth.authenticate(name, password, request.ip);
    if (!user) throw new HttpError(401, 'Wrong name or password');
    return reply.header('set-cookie', auth.issue(user, isSecure(request))).send({ user: sessionUser(user) });
  });

  app.post('/api/logout', allow('session'), async (request, reply) => reply.header('set-cookie', auth.logout(isSecure(request))).send({ user: null }));

  /** Ends every session of the signed-in user, in every browser, this one included. */
  app.post('/api/logout/all', allow('session'), async (request, reply) => {
    users.endSessions(signedIn(request).name);
    return reply.header('set-cookie', auth.logout(isSecure(request))).send({ user: null });
  });

  /** A new password for the signed-in user: every other browser is signed out, this one gets a new session. */
  app.put('/api/account/password', allow('session'), async (request, reply) => {
    const user = signedIn(request);
    const { current, next } = passwordChange.parse(request.body);
    if (user.builtIn) throw new HttpError(409, 'Your password is UI_PASSWORD in the environment; change it there');
    if (!(await auth.authenticate(user.name, current, request.ip))) throw new HttpError(403, 'The current password is wrong');
    await users.update(user.name, { password: next }, user.name);
    options.record('changed', 'Own password changed');
    return reply.header('set-cookie', auth.issue(users.find(user.name)!, isSecure(request))).send({ ok: true });
  });

  // --- Setup ---------------------------------------------------------------

  /** Also prints the setup code to the log again while it is needed, for whoever opens the wizard. */
  app.get('/api/setup', allow('setup'), async (): Promise<SetupInfo> => {
    const { name, maxPlayers, password: joinPassword } = store.load().instance;
    auth.announceSetupCode();
    return {
      codeRequired: auth.setupOpen,
      serverInstalled: server.installed,
      steamcmdInstalled: steam.installed,
      server: { name, maxPlayers, password: joinPassword },
    };
  });

  /** Signs in to Steam and nothing else. Installs SteamCMD first when it is missing. */
  app.post('/api/verify/steam', allow('setup', open), async (request) => {
    const { code, ...account } = steamAccount.and(z.object({ code: setupCode })).parse(request.body);
    auth.checkSetupCode(code);
    await verified(() => steam.checkLogin(account));
    return { ok: true };
  });

  /** One Workshop search with the key. */
  app.post('/api/verify/api-key', allow('setup', open), async (request) => {
    const { key, code } = z.object({ key: z.string().trim().min(1), code: setupCode }).parse(request.body);
    auth.checkSetupCode(code);
    await verified(() => workshop.checkKey(key));
    return { ok: true };
  });

  /**
   * Saves everything the wizard asked for, signs the user in and starts the server. Without a
   * built-in owner, the wizard's visitor becomes the first owner.
   */
  app.post('/api/setup', allow('setup', open), async (request, reply) => {
    if (secrets.isSetUp) throw new HttpError(409, 'The manager is already set up');
    const { code, owner, server: settings, ...values } = setupRequest.parse(request.body);
    auth.checkSetupCode(code);
    if (!users.hasBuiltIn && !owner) throw new HttpError(400, 'Choose a name and a password for the owner');
    if (Boolean(values.steamUsername) !== Boolean(values.steamPassword)) {
      throw new HttpError(400, 'Enter both the Steam account name and its password');
    }
    const problem = values.steamUsername && steamAccountProblem({ username: values.steamUsername, password: values.steamPassword });
    if (problem) throw new HttpError(400, problem);
    if (!values.steamUsername && !server.installed) throw new HttpError(400, 'A Steam account is needed to install the server');

    const instance = instanceSchema.parse({ ...store.load().instance, ...settings });
    const first = users.hasBuiltIn ? null : await users.prepare({ ...owner!, role: 'owner' });
    // Nothing is awaited from here on: of two setups at the same time, only the first gets through.
    if (secrets.isSetUp) throw new HttpError(409, 'The manager is already set up');
    if (first) users.add(first);
    secrets.setUp(values);
    store.saveInstance(instance);
    const user = first ? users.find(first.name)! : signedIn(request);
    const done = [
      ...(first ? [`owner ${user.name} added`] : []),
      ...(Object.keys(ACCOUNT_NAMES) as (keyof typeof ACCOUNT_NAMES)[]).flatMap((key) => (values[key] ? [`${ACCOUNT_NAMES[key]} set`] : [])),
      'server settings saved',
    ];
    actingAs(user.name, () => options.record('changed', `Setup done: ${done.join(', ')}`));
    // Long-running: the Overview shows the progress.
    if (!server.busy && server.state === 'stopped') actingAs(user.name, options.start).catch(() => {});
    return reply.header('set-cookie', auth.issue(user, isSecure(request))).send({ user: sessionUser(user) });
  });

  // --- Accounts ------------------------------------------------------------

  app.get('/api/accounts', allow('accounts'), async (): Promise<Accounts> => secrets.summary());

  /** Checks what it is given the same way the wizard does, then saves it. */
  app.put('/api/accounts', allow('accounts'), async (request) => {
    const { steam: account, steamApiKey, adminPassword } = accountsUpdate.parse(request.body);
    if (account) await verified(() => steam.checkLogin(account));
    if (steamApiKey) await verified(() => workshop.checkKey(steamApiKey));

    // The in-game admin password is written into serverDZ.cfg at the start.
    const adminChanged = adminPassword !== undefined && adminPassword !== secrets.values.adminPassword;
    secrets.update({ steamUsername: account?.username, steamPassword: account?.password, steamApiKey, adminPassword });
    if (adminChanged) server.markRestartNeeded();
    const what = (entry: string, value: string | undefined) => (value === undefined ? [] : [`${entry} ${value ? 'set' : 'removed'}`]);
    const parts = [...what(ACCOUNT_NAMES.steamUsername, account?.username), ...what(ACCOUNT_NAMES.steamApiKey, steamApiKey), ...what(ACCOUNT_NAMES.adminPassword, adminPassword)];
    if (parts.length > 0) options.record('changed', `Accounts changed: ${parts.join(', ')}`);
    return secrets.summary();
  });
}
