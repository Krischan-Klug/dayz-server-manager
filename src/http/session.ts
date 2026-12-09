import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { actingAs } from '../actor.js';
import { HttpError } from '../errors.js';
import { messageOf } from '../shared/format.js';
import type { Accounts, AccountsUpdate, LoginRequest, PasswordChange, Progress, Session, SetupInfo, SetupRequest, SteamCheck } from '../shared/types.js';
import { steamProgress } from '../steam/progress.js';
import { steamAccountProblem, SteamGuardRequired } from '../steam/steamcmd.js';
import type { Principal } from '../users.js';
import { allow, sessionUser, signedIn } from './access.js';
import type { Services } from './routes.js';

/** Body limit of the routes that anyone may reach */
const OPEN_BODY_LIMIT = 16 * 1024;
const open = { bodyLimit: OPEN_BODY_LIMIT };

/** The setup code; only checked while the setup is open to anyone */
const setupCode = z.string().max(100).optional();

const steamAccount = z
  .object({ username: z.string().trim().min(1), password: z.string().min(1), guardCode: z.string().trim().optional() })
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

/**
 * Runs a check of an account; its failure becomes a 422 with the reason Steam gave. A Steam Guard
 * code that is missing or was not accepted says so in `guardRequired`, for the UI to ask for one.
 */
async function verified(check: () => Promise<void>): Promise<void> {
  try {
    await check();
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(422, messageOf(error), error instanceof SteamGuardRequired ? { guardRequired: true } : {});
  }
}

/** Login and logout, the signed-in user's password, the first-run setup and the accounts. */
export function sessionRoutes(app: FastifyInstance, { auth, users, secureCookies, accounts, steam, workshop, controller, events, version }: Services): void {
  // Records changes of the own password and of the accounts, never with a value.
  const { record } = events;
  /** Whether the session cookie is marked Secure: always with COOKIE_SECURE, otherwise when the proxy reports HTTPS */
  const isSecure = (request: FastifyRequest) => secureCookies || request.headers['x-forwarded-proto'] === 'https';

  /**
   * The Steam login checks that run, each with its step. Kept in memory only, and only
   * the step derived from SteamCMD's output: its lines belong to an account that is not saved yet.
   */
  const steamChecks: { progress: Progress | null }[] = [];
  const checkSteam = async (account: z.infer<typeof steamAccount>) => {
    const describe = steamProgress();
    // Of checks that run at the same time the latest is shown; each one that ends removes only itself.
    const check: { progress: Progress | null } = { progress: null };
    steamChecks.push(check);
    try {
      await steam.checkLogin(account, (event) => (check.progress = describe(event) ?? check.progress));
    } finally {
      steamChecks.splice(steamChecks.indexOf(check), 1);
    }
  };

  /** The session of `user`, null without one. */
  const sessionOf = (user: Principal | null): Session => ({
    user: user && sessionUser(user),
    setupRequired: !accounts.isSetUp,
    builtInOwner: users.hasBuiltIn,
    version,
  });

  app.get('/api/session', allow('public'), async (request): Promise<Session> => sessionOf(request.user));

  /** Signs in: sets the session cookie. */
  app.post('/api/session', allow('public', open), async (request, reply) => {
    const { name, password } = loginRequest.parse(request.body);
    const user = await auth.authenticate(name, password, request.ip);
    if (!user) throw new HttpError(401, 'Wrong name or password');
    return reply.header('set-cookie', auth.issue(user, isSecure(request))).send(sessionOf(user));
  });

  /** Signs out of this browser. */
  app.delete('/api/session', allow('session'), async (request, reply) => reply.header('set-cookie', auth.logout(isSecure(request))).send({ ok: true }));

  /** Ends every session of the signed-in user, in every browser, this one included. */
  app.delete('/api/session/all', allow('session'), async (request, reply) => {
    users.endSessions(signedIn(request).name);
    return reply.header('set-cookie', auth.logout(isSecure(request))).send({ ok: true });
  });

  /** A new password for the signed-in user: every other browser is signed out, this one gets a new session. */
  app.put('/api/session/password', allow('session'), async (request, reply) => {
    const user = signedIn(request);
    const { current, next } = passwordChange.parse(request.body);
    if (user.builtIn) throw new HttpError(409, 'Your password is UI_PASSWORD in the environment; change it there');
    if (!(await auth.authenticate(user.name, current, request.ip))) throw new HttpError(403, 'The current password is wrong');
    await users.update(user.name, { password: next }, user.name);
    record('changed', 'Own password changed');
    return reply.header('set-cookie', auth.issue(users.find(user.name)!, isSecure(request))).send({ ok: true });
  });

  // --- Setup ---------------------------------------------------------------

  /** Also prints the setup code to the log again while it is needed, for whoever opens the wizard. */
  app.get('/api/setup', allow('setup'), async (): Promise<SetupInfo> => {
    auth.announceSetupCode();
    return { codeRequired: auth.setupOpen, serverInstalled: controller.installed, steamcmdInstalled: steam.installed };
  });

  /** Signs in to Steam and nothing else. Installs SteamCMD first when it is missing. */
  app.post('/api/verify/steam', allow('setup', open), async (request) => {
    const { code, ...account } = steamAccount.and(z.object({ code: setupCode })).parse(request.body);
    auth.checkSetupCode(code);
    await verified(() => checkSteam(account));
    return { ok: true };
  });

  /** Where the Steam check that runs is, for whoever waits for it: the step alone, nothing of the account. */
  app.get('/api/verify/steam', allow('setup'), async (): Promise<SteamCheck> => ({ progress: steamChecks.at(-1)?.progress ?? null }));

  /** One Workshop search with the key. */
  app.post('/api/verify/api-key', allow('setup', open), async (request) => {
    const { key, code } = z.object({ key: z.string().trim().min(1), code: setupCode }).parse(request.body);
    auth.checkSetupCode(code);
    await verified(() => workshop.checkKey(key));
    return { ok: true };
  });

  /**
   * Saves everything the wizard asked for and signs the user in, answering the session. Nothing is installed or started:
   * that is the Start button's. Without a built-in owner, the wizard's visitor becomes the first owner.
   */
  app.post('/api/setup', allow('setup', open), async (request, reply) => {
    if (accounts.isSetUp) throw new HttpError(409, 'The manager is already set up');
    const { code, owner, ...given } = setupRequest.parse(request.body);
    // The in-game admin password is set under Config → Access & permissions.
    const values = { ...given, adminPassword: '' };
    auth.checkSetupCode(code);
    if (!users.hasBuiltIn && !owner) throw new HttpError(400, 'Choose a name and a password for the owner');
    if (Boolean(values.steamUsername) !== Boolean(values.steamPassword)) {
      throw new HttpError(400, 'Enter both the Steam account name and its password');
    }
    const problem = values.steamUsername && steamAccountProblem({ username: values.steamUsername, password: values.steamPassword });
    if (problem) throw new HttpError(400, problem);
    if (!values.steamUsername && !controller.installed) throw new HttpError(400, 'A Steam account is needed to install the server');

    const first = users.hasBuiltIn ? null : await users.prepare({ ...owner!, role: 'owner' });
    // Nothing is awaited from here on: of two setups at the same time, only the first gets through.
    if (accounts.isSetUp) throw new HttpError(409, 'The manager is already set up');
    if (first) users.add(first);
    accounts.setUp(values);
    const user = first ? users.find(first.name)! : signedIn(request);
    const done = [
      ...(first ? [`owner ${user.name} added`] : []),
      ...(Object.keys(ACCOUNT_NAMES) as (keyof typeof ACCOUNT_NAMES)[]).flatMap((key) => (values[key] ? [`${ACCOUNT_NAMES[key]} set`] : [])),
    ];
    actingAs(user.name, () => record('changed', done.length > 0 ? `Setup done: ${done.join(', ')}` : 'Setup done'));
    return reply.header('set-cookie', auth.issue(user, isSecure(request))).send(sessionOf(user));
  });

  // --- Accounts ------------------------------------------------------------

  app.get('/api/accounts', allow('accounts'), async (): Promise<Accounts> => accounts.summary());

  /** Checks what it is given the same way the wizard does, then saves it. */
  app.patch('/api/accounts', allow('accounts'), async (request): Promise<Accounts> => {
    const { steam: account, steamApiKey, adminPassword } = accountsUpdate.parse(request.body);
    if (account) await verified(() => checkSteam(account));
    if (steamApiKey) await verified(() => workshop.checkKey(steamApiKey));

    // The in-game admin password is written into serverDZ.cfg at the start.
    const adminChanged = adminPassword !== undefined && adminPassword !== accounts.values.adminPassword;
    accounts.update({ steamUsername: account?.username, steamPassword: account?.password, steamApiKey, adminPassword });
    if (adminChanged) controller.markRestartNeeded();
    const what = (entry: string, value: string | undefined) => (value === undefined ? [] : [`${entry} ${value ? 'set' : 'removed'}`]);
    const parts = [...what(ACCOUNT_NAMES.steamUsername, account?.username), ...what(ACCOUNT_NAMES.steamApiKey, steamApiKey), ...what(ACCOUNT_NAMES.adminPassword, adminPassword)];
    if (parts.length > 0) record('changed', `Accounts changed: ${parts.join(', ')}`);
    return accounts.summary();
  });
}
