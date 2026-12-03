import fs from 'node:fs';
import path from 'node:path';
import type { HTTPMethods } from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { actor } from '../actor.js';
import { ConfigFiles } from '../config/files.js';
import { DEFAULT_INSTANCE } from '../config/defaults.js';
import { ConfigStore } from '../config/store.js';
import { Economy } from '../economy/economy.js';
import { CrashReports } from '../crashes.js';
import { HttpError } from '../errors.js';
import { LogFiles } from '../logfiles.js';
import { LogBus } from '../logs.js';
import type { EventLog } from '../events.js';
import type { ServerSnapshot } from '../hooks/format.js';
import { Hooks } from '../hooks/hooks.js';
import { HookStore } from '../hooks/store.js';
import type { Maintenance } from '../maintenance/maintenance.js';
import { Metrics } from '../metrics.js';
import { AccessLists } from '../players/access.js';
import { Announcer } from '../players/announcer.js';
import { Bans } from '../players/bans.js';
import { battlEyeGuid } from '../players/ids.js';
import { KnownPlayers } from '../players/known.js';
import { SecretStore } from '../secrets.js';
import type { ServerController } from '../server/controller.js';
import type { Role } from '../shared/roles.js';
import type { ServerAction, SetupRequest } from '../shared/types.js';
import type { Fetch, Workshop } from '../steam/workshop.js';
import { tempDir } from '../testing.js';
import { UserStore } from '../users.js';
import { buildApp } from './app.js';
import { Auth } from './auth.js';

const GOOD_KEY = 'test-key-accepted';
const PLAYER_GUID = '0123456789abcdef0123456789abcdef';
const OTHER_GUID = 'fedcba9876543210fedcba9876543210';
/** A made-up Steam64 ID */
const STEAM_ID = '76561190000000001';
const SNAPSHOT: ServerSnapshot = { name: 'Test', state: 'running', players: 0, maxPlayers: 40, restart: null, build: null };

const OWNER = { name: 'boss', password: 'owner-pass-1' };
const SETUP: SetupRequest = {
  owner: OWNER,
  steamUsername: 'steam_user',
  steamPassword: 'steam-pass-1',
  steamApiKey: '',
};

interface CallOptions {
  cookie?: string;
  headers?: Record<string, string>;
  /** The client's address */
  from?: string;
}

/** The app with fakes for Steam and the server, and real config files and crash reports. */
function manager(envPassword = '', secureCookies = false, allowPrivateHooks = true) {
  const dir = tempDir();
  const secrets = new SecretStore(path.join(dir, 'secrets.json'));
  const users = new UserStore(path.join(dir, 'users.json'), envPassword);
  const store = new ConfigStore(path.join(dir, 'instance.yaml'), path.join(dir, 'content/content.yaml'), () => {});
  const files = new ConfigFiles(path.join(dir, 'server'), () => store.load().content.mission);
  const rcon: string[] = [];
  const events: string[] = [];
  const server = {
    installed: false,
    busy: false,
    state: 'stopped',
    restartNotes: 0,
    markRestartNeeded: () => server.restartNotes++,
    configCheck: () => ({ state: 'not-installed' }),
    /** RCon as the player routes see it: connected */
    status: () => ({ state: 'running' as const, rconConnected: true }),
    /** Answers `players` with one player in slot 0, `bans` with one ban of each kind */
    command: async (command: string) => {
      rcon.push(command);
      if (command === 'players') return `0   10.0.0.5:2304    42   ${PLAYER_GUID}(OK) Survivor`;
      return command === 'bans' ? `GUID Bans:\n0  ${OTHER_GUID} perm Cheating\n\nIP Bans:\n1  10.0.0.9 120 Spam` : '';
    },
  };
  const known = new KnownPlayers(path.join(dir, 'players.json'), () => {});
  known.seen({ slot: 3, name: 'Cheater', guid: OTHER_GUID });
  const steamChecks: string[] = [];
  const actions: ServerAction[] = [];
  const logs = new LogBus(1500, () => {});
  let steamFailure: string | null = null;
  /** A Steam check waits for this, so a test can look at it while it runs */
  let steamGate: Promise<void> | undefined;
  const crashes = new CrashReports({
    dir: path.join(dir, 'crashes'),
    profilesDir: path.join(dir, 'server/profiles'),
    origin: () => ({ instance: 'Test', mission: 'empty.sahrani', gameBuild: '100', mods: [{ id: '1559212036', name: 'cf', title: 'CF' }] }),
    log: () => {},
  });
  const hookRequests: { url: string; body: string }[] = [];
  const hookFetch: Fetch = async (url, init) => {
    hookRequests.push({ url, body: String(init.body) });
    return new Response(null, { status: 204 });
  };
  fs.mkdirSync(path.join(dir, 'ui/assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'ui/index.html'), '<div id="root"></div>');
  fs.writeFileSync(path.join(dir, 'ui/assets/app.js'), 'run()');

  const app = buildApp({
    uiDir: path.join(dir, 'ui'),
    auth: new Auth({
      keyFile: path.join(dir, 'session-key'),
      envPassword,
      users,
      setupOpen: () => !secrets.isSetUp && !users.hasBuiltIn,
      log: (text) => logs.push('manager', text),
    }),
    users,
    trustProxy: false,
    secureCookies,
    secrets,
    store,
    steam: {
      installed: true,
      checkLogin: async ({ username }, progress) => {
        steamChecks.push(username);
        progress?.({ kind: 'login' });
        await steamGate;
        if (steamFailure) throw new Error(steamFailure);
      },
    },
    workshop: {
      checkKey: async (key: string) => {
        if (key !== GOOD_KEY) throw new HttpError(422, 'Steam rejected the Steam Web API key');
      },
    } as unknown as Workshop,
    controller: server as unknown as ServerController,
    maintenance: {
      act: async (action: ServerAction) => void actions.push(action),
      applyUpdates: () => ({ checking: false }),
    } as unknown as Maintenance,
    files,
    economy: new Economy(files, () => store.load().content, (id) => path.join(dir, 'workshop', id)),
    packages: {} as never,
    // Records who the event is by, as the event log does.
    events: { record: (type: string, text: string) => events.push(`${type}: ${text}${actor() ? ` (by ${actor()})` : ''}`) } as unknown as EventLog,
    hooks: new Hooks({ store: new HookStore(path.join(dir, 'hooks.json')), instance: () => 'Test', server: () => SNAPSHOT, log: () => {}, fetch: hookFetch }),
    backups: {} as never,
    crashes,
    players: {
      announcer: new Announcer({ command: server.command, settings: () => store.load().instance, players: () => 1, nextRestart: () => null }),
      known,
      bans: new Bans(path.join(dir, 'server'), server),
      access: new AccessLists(path.join(dir, 'server')),
    },
    log: logs,
    logFiles: new LogFiles(path.join(dir, 'server'), () => null),
    metrics: new Metrics({
      file: path.join(dir, 'metrics.jsonl'),
      dataDir: dir,
      runner: { stats: async () => ({ cpu: 12.5, memory: 1024, memoryTotal: 4096 }) },
      players: () => 1,
      record: () => {},
      log: () => {},
    }),
    version: '1.2.3',
    allowPrivateHooks,
  });
  /** The setup code the manager printed to its log, while the setup is open to anyone */
  const code = /Setup code: (\w+)/.exec(logs.history().find((entry) => entry.text.startsWith('Setup code'))?.text ?? '')?.[1];

  const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object | string, cookie?: string | CallOptions) => {
    const options = typeof cookie === 'object' ? cookie : { cookie };
    const headers = { ...(options.cookie ? { cookie: options.cookie } : {}), ...options.headers };
    const response = await app.inject({ method, url, payload, headers, remoteAddress: options.from });
    const setCookie = response.headers['set-cookie'];
    const json = response.headers['content-type']?.toString().startsWith('application/json');
    return {
      status: response.statusCode,
      body: json ? response.json() : response.body,
      headers: response.headers,
      cookie: typeof setCookie === 'string' ? setCookie.split(';')[0] : undefined,
      setCookie,
    };
  };
  const login = async (name: string, password: string, from?: string) => (await call('POST', '/api/login', { name, password }, { from })).cookie;

  return {
    app,
    dir,
    code,
    secrets,
    users,
    store,
    server,
    rcon,
    events,
    hookRequests,
    steamChecks,
    actions,
    crashes,
    logs,
    call,
    login,
    failSteam: (message: string | null) => (steamFailure = message),
    /** Holds every Steam check from now on until the returned function is called. */
    holdSteam: () => {
      let release!: () => void;
      steamGate = new Promise<void>((resolve) => (release = resolve));
      return release;
    },
  };
}

/** Every method and path of Fastify's route tree, as `printRoutes({ commonPrefix: false })` draws it. */
function registeredRoutes(tree: string): [HTTPMethods, string][] {
  const parents: string[] = [];
  return tree.split('\n').flatMap((line): [HTTPMethods, string][] => {
    const match = /^([│ ]*)[├└]── (\S+)(?: \(([^)]+)\))?$/.exec(line);
    if (!match) return [];
    const [, indent, segment, methods] = match;
    parents.length = indent!.length / 4;
    const url = (parents.at(-1) ?? '') + segment;
    parents.push(url);
    return (methods?.split(', ') ?? []).map((method) => [method as HTTPMethods, url]);
  });
}

/** A manager that is set up, with the owner's session, a named server and an in-game admin password. */
async function setUp(envPassword = '', secureCookies = false) {
  const instance = manager(envPassword, secureCookies);
  const { cookie } = await instance.call('POST', '/api/setup', { ...SETUP, code: instance.code });
  instance.secrets.update({ adminPassword: 'admin-pass-1' });
  instance.store.saveInstance({ ...instance.store.load().instance, name: 'Test Server' });
  // The setup's own entry is checked with the setup; each test sees only what it caused.
  instance.events.length = 0;
  /** Adds a user and signs it in */
  const signedIn = async (name: string, role: Role) => {
    await instance.users.create({ name, role, password: `${name}-pass-123` });
    return (await instance.login(name, `${name}-pass-123`))!;
  };
  return { ...instance, cookie: cookie!, signedIn };
}

describe('first-run setup', () => {
  it('is open to whoever has the setup code from the log when UI_PASSWORD is not set, and closes once done', async () => {
    const { call, actions, events, store, steamChecks, users, code, logs, dir } = manager();
    expect(code).toMatch(/^[0-9a-f]{10}$/);
    expect((await call('GET', '/api/session')).body).toEqual({ user: null, setupRequired: true, builtInOwner: false, version: '1.2.3' });
    expect((await call('GET', '/api/config')).status).toBe(401);
    expect((await call('GET', '/api/setup')).body).toEqual({ codeRequired: true, serverInstalled: false, steamcmdInstalled: true });
    // Loading the wizard prints the same code again.
    expect(logs.history().filter((entry) => entry.text.includes(`Setup code: ${code}`))).toHaveLength(2);

    // Without the code, or with a wrong one, nothing happens.
    expect(await call('POST', '/api/verify/steam', { username: 'steam_user', password: 'steam-pass-1' })).toMatchObject({ status: 403 });
    expect(await call('POST', '/api/verify/api-key', { key: GOOD_KEY, code: 'wrong' })).toMatchObject({ status: 403 });
    expect(await call('POST', '/api/setup', { ...SETUP, code: 'wrong' })).toMatchObject({
      status: 403,
      body: { error: 'Wrong setup code. It is printed in the manager log.' },
    });
    expect(steamChecks).toEqual([]);
    const typed = ` ${code!.toUpperCase()} `;
    expect((await call('POST', '/api/verify/steam', { username: 'steam_user', password: 'steam-pass-1', code: typed })).body).toEqual({ ok: true });
    expect(steamChecks).toEqual(['steam_user']);

    const setup = { ...SETUP, code };
    const { owner: _, ...withoutOwner } = setup;
    expect((await call('POST', '/api/setup', withoutOwner)).body).toEqual({ error: 'Choose a name and a password for the owner' });
    expect((await call('POST', '/api/setup', { ...setup, owner: { name: 'boss', password: 'short' } })).status).toBe(400);
    expect((await call('POST', '/api/setup', { ...setup, owner: { name: 'no spaces', password: 'owner-pass-1' } })).status).toBe(400);
    expect((await call('POST', '/api/setup', { ...setup, owner: { name: 'owner', password: 'owner-pass-1' } })).status).toBe(409);
    expect((await call('POST', '/api/setup', { ...setup, steamUsername: '', steamPassword: '' })).body).toEqual({
      error: 'A Steam account is needed to install the server',
    });

    // The first visitor with the code becomes the owner.
    const done = await call('POST', '/api/setup', { ...setup, owner: { name: 'Boss', password: 'owner-pass-1' } });
    expect(done).toMatchObject({ status: 200, body: { user: { name: 'boss', role: 'owner', builtIn: false } } });
    expect(done.cookie).toMatch(/^dzm_session=/);
    // The setup only saves: installing and starting is the Start button's.
    expect(actions).toEqual([]);
    expect(events).toEqual(['changed: Setup done: owner boss added, Steam account set (by boss)']);
    expect(users.list()).toMatchObject([{ name: 'boss', role: 'owner' }]);
    // The server keeps its defaults; its settings are set under Config.
    expect(store.load().instance).toEqual(DEFAULT_INSTANCE);
    expect((await call('GET', '/api/session', undefined, done.cookie)).body).toEqual({
      user: { name: 'boss', role: 'owner', builtIn: false },
      setupRequired: false,
      builtInOwner: false,
      version: '1.2.3',
    });
    // The code is no account: it is not stored.
    expect(fs.readFileSync(path.join(dir, 'secrets.json'), 'utf8')).not.toContain(code);

    // Closed now: nothing open without a session, and a second setup is refused.
    expect((await call('POST', '/api/setup', { ...setup, owner: { name: 'other', password: 'other-pass-1' } })).status).toBe(401);
    expect((await call('POST', '/api/verify/steam', { username: 'a', password: 'b', code })).status).toBe(401);
    expect((await call('POST', '/api/setup', setup, done.cookie)).status).toBe(409);
    expect(users.list()).toHaveLength(1);

    // Without a Steam account once the server is installed.
    const installed = manager();
    installed.server.installed = true;
    expect((await installed.call('POST', '/api/setup', { ...SETUP, code: installed.code, steamUsername: '', steamPassword: '' })).status).toBe(200);
    expect(installed.secrets.summary().steamPassword).toBe(false);
  });

  it('lets only one of two setups at the same time through', async () => {
    const { call, users, code } = manager();
    const [first, second] = await Promise.all([
      call('POST', '/api/setup', { ...SETUP, code }),
      call('POST', '/api/setup', { ...SETUP, code, owner: { name: 'rival', password: 'rival-pass-1' } }),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    expect(users.list()).toHaveLength(1);
  });

  it('needs the built-in owner to sign in first when UI_PASSWORD is set', async () => {
    const { call, login, secrets, users, code } = manager('env-pass-123');
    // No setup code: only the built-in owner can do the setup.
    expect(code).toBeUndefined();
    expect((await call('GET', '/api/session')).body).toEqual({ user: null, setupRequired: true, builtInOwner: true, version: '1.2.3' });
    expect((await call('GET', '/api/setup')).status).toBe(401);
    expect((await call('POST', '/api/setup', SETUP)).status).toBe(401);

    const cookie = await login('Owner', 'env-pass-123');
    expect((await call('GET', '/api/setup', undefined, cookie)).body).toMatchObject({ codeRequired: false });
    const { owner: _, ...withoutOwner } = SETUP;
    expect((await call('POST', '/api/setup', withoutOwner, cookie)).status).toBe(200);
    expect(secrets.summary()).toMatchObject({ steamUsername: 'steam_user' });
    expect(users.list()).toEqual([{ name: 'owner', role: 'owner', builtIn: true, createdAt: null, lastLogin: expect.any(String) }]);
    expect((await call('GET', '/api/session', undefined, cookie)).body).toMatchObject({ user: { name: 'owner', role: 'owner', builtIn: true } });
  });

  it('tells whoever waits for a Steam check where it is, and nothing once it is over', async () => {
    const { call, holdSteam, code } = manager();
    expect((await call('GET', '/api/verify/steam')).body).toEqual({ progress: null });

    const release = holdSteam();
    const check = call('POST', '/api/verify/steam', { username: 'steam_user', password: 'steam-pass-1', code });
    await vi.waitFor(async () => expect((await call('GET', '/api/verify/steam')).body).toEqual({ progress: { step: 'Signing in to Steam' } }));
    release();
    expect((await check).status).toBe(200);
    expect((await call('GET', '/api/verify/steam')).body).toEqual({ progress: null });
  });

  it('shows what Steam says about an account or key', async () => {
    const { call, failSteam, code } = manager();
    failSteam('Steam login failed: Steam Guard is switched on for this account');
    expect(await call('POST', '/api/verify/steam', { username: 'steam_user', password: 'steam-pass-1', code })).toMatchObject({
      status: 422,
      body: { error: 'Steam login failed: Steam Guard is switched on for this account' },
    });
    expect((await call('POST', '/api/verify/api-key', { key: GOOD_KEY, code })).body).toEqual({ ok: true });
    expect(await call('POST', '/api/verify/api-key', { key: 'test-key-rejected', code })).toMatchObject({ status: 422 });
  });

  it('limits the open routes', async () => {
    const { call, code } = manager();
    // Wrong codes count too, so the code cannot be guessed.
    for (let attempt = 0; attempt < 20; attempt++) await call('POST', '/api/verify/api-key', { key: GOOD_KEY, code: 'guess' });
    expect((await call('POST', '/api/verify/api-key', { key: GOOD_KEY, code })).status).toBe(429);
  });
});

describe('accounts', () => {
  it('never sends secrets to the browser', async () => {
    const { call, cookie } = await setUp();
    const { body } = await call('GET', '/api/accounts', undefined, cookie);
    expect(body).toEqual({ steamUsername: 'steam_user', steamPassword: true, steamApiKey: false, adminPassword: true });
    expect(JSON.stringify(body)).not.toMatch(/steam-pass-1|admin-pass-1/);
  });

  it('checks before saving and applies the change at once', async () => {
    const { call, cookie, secrets, steamChecks, failSteam } = await setUp();

    failSteam('Steam login failed: wrong account name or password');
    expect((await call('PUT', '/api/accounts', { steam: { username: 'other_user', password: 'other-pass' } }, cookie)).status).toBe(422);
    expect(secrets.values.steamUsername).toBe('steam_user');

    // What SteamCMD could take for commands never reaches it.
    expect((await call('PUT', '/api/accounts', { steam: { username: 'user +quit', password: 'x' } }, cookie)).status).toBe(400);
    expect((await call('PUT', '/api/accounts', { steam: { username: 'other_user', password: 'a"b' } }, cookie)).status).toBe(400);

    failSteam(null);
    const saved = await call('PUT', '/api/accounts', { steam: { username: 'other_user', password: 'other-pass' }, adminPassword: '' }, cookie);
    expect(saved.body).toMatchObject({ steamUsername: 'other_user', adminPassword: false });
    expect(steamChecks.at(-1)).toBe('other_user');
    expect(secrets.values).toMatchObject({ steamUsername: 'other_user', steamPassword: 'other-pass', adminPassword: '' });

    expect((await call('PUT', '/api/accounts', { steamApiKey: 'test-key-rejected' }, cookie)).status).toBe(422);
    expect((await call('PUT', '/api/accounts', { steamApiKey: GOOD_KEY }, cookie)).body).toMatchObject({ steamApiKey: true });
    expect((await call('PUT', '/api/accounts', { steamApiKey: '' }, cookie)).body).toMatchObject({ steamApiKey: false });
  });

  it('notes the changes that only the next start applies', async () => {
    const { call, cookie, server, store } = await setUp();
    const { instance, content } = store.load();
    const saveInstance = (changed: object) =>
      call('PUT', '/api/config/instance', { revision: store.load().revisions.instance, instance: changed }, cookie);
    const saveContent = (changed: object) => call('PUT', '/api/config/content', { revision: store.load().revisions.content, content: changed }, cookie);

    await saveInstance({ ...instance, restart: { ...instance.restart, times: ['06:00'] } });
    await saveContent(content);
    await call('PUT', '/api/accounts', { steamApiKey: GOOD_KEY }, cookie);
    await call('PUT', '/api/accounts', { adminPassword: 'admin-pass-1' }, cookie);
    expect(server.restartNotes).toBe(0);

    await saveInstance({ ...instance, maxPlayers: 10 });
    await saveContent({ ...content, mission: 'empty.sahrani' });
    await call('PUT', '/api/accounts', { adminPassword: 'admin-pass-2' }, cookie);
    expect(server.restartNotes).toBe(3);
  });

  it('marks the cookie Secure behind HTTPS, or always with COOKIE_SECURE', async () => {
    const plain = manager();
    expect((await plain.call('POST', '/api/setup', { ...SETUP, code: plain.code })).setCookie).not.toContain('Secure');
    expect((await plain.call('POST', '/api/login', OWNER, { headers: { 'x-forwarded-proto': 'https' } })).setCookie).toContain('; Secure');
    const forced = await setUp('', true);
    expect((await forced.call('POST', '/api/login', OWNER)).setCookie).toContain('; Secure');
  });
});

describe('sessions', () => {
  it('signs in by name, ignoring its case, and refuses a wrong name or password alike', async () => {
    const { call, login } = await setUp();
    expect(await call('POST', '/api/login', { name: 'boss', password: 'wrong-pass-1' })).toMatchObject({ status: 401, body: { error: 'Wrong name or password' } });
    expect(await call('POST', '/api/login', { name: 'nobody', password: 'owner-pass-1' })).toMatchObject({ status: 401, body: { error: 'Wrong name or password' } });
    const cookie = await login('BOSS', 'owner-pass-1');
    expect((await call('GET', '/api/session', undefined, cookie)).body).toMatchObject({ user: { name: 'boss', role: 'owner' } });
    // A cookie with another name in it is not valid.
    expect((await call('GET', '/api/session', undefined, cookie!.replace('.boss.', '.mia.'))).body).toMatchObject({ user: null });
  });

  it('changes the own password and ends the other sessions', async () => {
    const { call, login, cookie } = await setUp();
    const other = await login('boss', 'owner-pass-1');
    expect(await call('PUT', '/api/account/password', { current: 'wrong-pass-1', next: 'new-pass-123' }, cookie)).toMatchObject({ status: 403 });
    expect((await call('PUT', '/api/account/password', { current: 'owner-pass-1', next: 'short' }, cookie)).status).toBe(400);

    const changed = await call('PUT', '/api/account/password', { current: 'owner-pass-1', next: 'new-pass-123' }, cookie);
    expect(changed.status).toBe(200);
    expect((await call('GET', '/api/accounts', undefined, other)).status).toBe(401);
    expect((await call('GET', '/api/accounts', undefined, cookie)).status).toBe(401);
    expect((await call('GET', '/api/accounts', undefined, changed.cookie)).status).toBe(200);
    expect(await login('boss', 'owner-pass-1')).toBeUndefined();
    expect(await login('boss', 'new-pass-123')).toMatch(/^dzm_session=/);
  });

  it('refuses a password change for the built-in owner', async () => {
    const { call, login } = manager('env-pass-123');
    const cookie = await login('owner', 'env-pass-123');
    expect(await call('PUT', '/api/account/password', { current: 'env-pass-123', next: 'new-pass-123' }, cookie)).toMatchObject({
      status: 409,
      body: { error: 'Your password is UI_PASSWORD in the environment; change it there' },
    });
  });

  it('never lets the sessions of a removed user sign in a new user of the same name', async () => {
    const { call, cookie, signedIn } = await setUp();
    const removed = await signedIn('mia', 'moderator');
    expect((await call('DELETE', '/api/users/mia', undefined, cookie)).status).toBe(200);
    await call('POST', '/api/users', { name: 'mia', role: 'admin', password: 'mia-pass-456' }, cookie);
    expect((await call('GET', '/api/session', undefined, removed)).body).toMatchObject({ user: null });
  });

  it('signs out everywhere only the user who asks', async () => {
    const { call, login, cookie, signedIn } = await setUp();
    const other = await login('boss', 'owner-pass-1');
    const someoneElse = await signedIn('mia', 'admin');
    const out = await call('POST', '/api/logout/all', undefined, cookie);
    expect(out.status).toBe(200);
    expect(out.setCookie).toMatch(/^dzm_session=;.*Max-Age=0/);
    expect((await call('GET', '/api/metrics', undefined, cookie)).status).toBe(401);
    expect((await call('GET', '/api/metrics', undefined, other)).status).toBe(401);
    expect((await call('GET', '/api/metrics', undefined, someoneElse)).status).toBe(200);
    expect((await call('POST', '/api/logout/all')).status).toBe(401);
  });

  it('signs out everywhere the built-in owner too', async () => {
    const { call, login } = manager('env-pass-123');
    const cookie = await login('owner', 'env-pass-123');
    expect((await call('POST', '/api/logout/all', undefined, cookie)).status).toBe(200);
    expect((await call('GET', '/api/session', undefined, cookie)).body).toMatchObject({ user: null });
    expect(await login('owner', 'env-pass-123')).toMatch(/^dzm_session=/);
  });
});

describe('users', () => {
  it('are managed by owners, and every change ends the sessions of the user it changes', async () => {
    const { call, cookie, login } = await setUp();
    const added = await call('POST', '/api/users', { name: 'Mia', role: 'moderator', password: 'mia-pass-123' }, cookie);
    expect(added.body).toEqual([
      { name: 'boss', role: 'owner', builtIn: false, createdAt: expect.any(String), lastLogin: null },
      { name: 'mia', role: 'moderator', builtIn: false, createdAt: expect.any(String), lastLogin: null },
    ]);
    expect(JSON.stringify(added.body)).not.toContain('scrypt');
    expect((await call('POST', '/api/users', { name: 'MIA', role: 'admin', password: 'mia-pass-123' }, cookie)).status).toBe(409);
    expect((await call('POST', '/api/users', { name: 'ab', role: 'admin', password: 'ab-pass-1234' }, cookie)).status).toBe(400);
    expect((await call('POST', '/api/users', { name: 'max', role: 'god', password: 'max-pass-123' }, cookie)).status).toBe(400);

    let mia = await login('mia', 'mia-pass-123');
    expect((await call('PUT', '/api/users/mia', { role: 'admin' }, cookie)).body).toContainEqual(expect.objectContaining({ name: 'mia', role: 'admin' }));
    expect((await call('GET', '/api/metrics', undefined, mia)).status).toBe(401);

    mia = await login('mia', 'mia-pass-123');
    expect((await call('PUT', '/api/users/mia', { password: 'mia-pass-456' }, cookie)).status).toBe(200);
    expect((await call('GET', '/api/metrics', undefined, mia)).status).toBe(401);
    expect(await login('mia', 'mia-pass-123')).toBeUndefined();

    mia = await login('mia', 'mia-pass-456');
    expect((await call('DELETE', '/api/users/mia', undefined, cookie)).body).toHaveLength(1);
    expect((await call('GET', '/api/metrics', undefined, mia)).status).toBe(401);
    expect((await call('DELETE', '/api/users/mia', undefined, cookie)).status).toBe(404);
  });

  it('never lets an owner demote or remove itself', async () => {
    const { call, cookie } = await setUp();
    expect(await call('PUT', '/api/users/boss', { role: 'admin' }, cookie)).toMatchObject({ status: 409, body: { error: 'You cannot change your own role' } });
    expect(await call('DELETE', '/api/users/boss', undefined, cookie)).toMatchObject({ status: 409, body: { error: 'You cannot remove yourself' } });
  });

  it('shows the built-in owner but never changes it', async () => {
    const { call, login, users } = manager('env-pass-123');
    const cookie = await login('owner', 'env-pass-123');
    await users.create({ name: 'boss', role: 'owner', password: 'owner-pass-1' });
    expect((await call('GET', '/api/users', undefined, cookie)).body).toMatchObject([
      { name: 'owner', builtIn: true },
      { name: 'boss', builtIn: false },
    ]);
    const boss = await login('boss', 'owner-pass-1');
    expect((await call('PUT', '/api/users/owner', { role: 'admin' }, boss)).status).toBe(409);
    expect((await call('PUT', '/api/users/owner', { password: 'new-pass-123' }, boss)).status).toBe(409);
    expect((await call('DELETE', '/api/users/owner', undefined, boss)).status).toBe(409);
    expect((await call('POST', '/api/users', { name: 'owner', role: 'admin', password: 'some-pass-123' }, boss)).status).toBe(409);
    // With the built-in owner, the last stored owner can go.
    expect((await call('DELETE', '/api/users/boss', undefined, cookie)).status).toBe(200);
  });
});

describe('roles', () => {
  it('refuses a route that does not declare who may use it', () => {
    const { app } = manager();
    expect(() => app.get('/api/undeclared', async () => ({}))).toThrow('GET /api/undeclared does not declare who may use it');
  });

  it('lets nobody without a session use any API route but the public ones', async () => {
    const { app } = await setUp();
    const routes = registeredRoutes(app.printRoutes({ commonPrefix: false })).filter(([, url]) => url.startsWith('/api/'));
    expect(routes.length).toBeGreaterThan(80);
    const reachable: string[] = [];
    for (const [method, url] of routes) {
      const { statusCode } = await app.inject({ method, url: url.replaceAll(/:\w+/g, 'x') });
      if (statusCode !== 401) reachable.push(`${method} ${url}`);
    }
    expect(reachable.sort()).toEqual(['GET /api/health', 'GET /api/session', 'HEAD /api/health', 'HEAD /api/session', 'POST /api/login']);
  });

  it('lets each role do what the role table allows, and nothing more', async () => {
    const { call, cookie, signedIn } = await setUp();
    const admin = await signedIn('ann', 'admin');
    const moderator = await signedIn('mona', 'moderator');
    const as = (who: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
      call(method, url, payload, who).then((response) => response.status);

    // Moderators read the Overview and the logs and act on players, nothing else.
    for (const url of ['/api/metrics', '/api/checks', '/api/logs', '/api/players/bans', '/api/players/whitelist']) {
      expect(await as(moderator, 'GET', url)).toBe(200);
    }
    expect(await as(moderator, 'POST', '/api/players/message', { message: 'Hello' })).toBe(200);
    expect(await as(moderator, 'PUT', '/api/players/whitelist/enabled', { enabled: true })).toBe(200);
    for (const [method, url] of [
      ['POST', '/api/rcon'],
      ['POST', '/api/server/stop'],
      ['POST', '/api/restart/plan'],
      ['GET', '/api/config'],
      ['GET', '/api/hooks'],
      ['GET', '/api/files'],
      ['GET', '/api/crashes/x.md'],
      ['GET', '/api/backups'],
      ['POST', '/api/world/wipe'],
      ['GET', '/api/packages'],
      ['GET', '/api/accounts'],
      ['GET', '/api/users'],
    ] as const) {
      expect(await as(moderator, method, url, {})).toBe(403);
    }
    const refused = await call('GET', '/api/config', undefined, moderator);
    expect(refused.body).toEqual({ error: 'Your role does not allow this' });

    // Admins run the server and its config, but not the accounts or the users.
    expect(await as(admin, 'POST', '/api/rcon', { command: 'players' })).toBe(200);
    expect(await as(admin, 'GET', '/api/config')).toBe(200);
    expect(await as(admin, 'GET', '/api/hooks')).toBe(200);
    expect(await as(admin, 'GET', '/api/crashes/x.md')).toBe(404);
    for (const [method, url] of [
      ['GET', '/api/accounts'],
      ['PUT', '/api/accounts'],
      ['GET', '/api/users'],
      ['POST', '/api/users'],
      ['DELETE', '/api/users/mona'],
      ['GET', '/api/setup'],
      ['POST', '/api/verify/steam'],
      ['GET', '/api/verify/steam'],
    ] as const) {
      expect(await as(admin, method, url, {})).toBe(403);
    }

    // Owners do everything.
    expect(await as(cookie, 'GET', '/api/accounts')).toBe(200);
    expect(await as(cookie, 'GET', '/api/users')).toBe(200);
  });

  it('covers the live log stream and file downloads like any other route', async () => {
    const { call, cookie, dir } = await setUp();
    fs.mkdirSync(path.join(dir, 'server'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'server/error_1.log'), 'error\n');
    expect((await call('GET', '/api/logs/live')).status).toBe(401);
    expect((await call('GET', '/api/logs/error_1.log/download')).status).toBe(401);
    expect((await call('GET', '/api/crashes/x.md/download')).status).toBe(401);
    expect((await call('GET', '/api/logs/error_1.log/download', undefined, cookie)).status).toBe(200);
  });
});

describe('audit', () => {
  it('names the user whose request caused an event', async () => {
    const { app, signedIn, events } = await setUp();
    const moderator = await signedIn('mona', 'moderator');
    // Over a real connection, so the user is known after the body has been read from the socket.
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    try {
      const response = await fetch(`${address}/api/players/0/kick`, {
        method: 'POST',
        headers: { cookie: moderator, 'content-type': 'application/json' },
        body: JSON.stringify({ guid: PLAYER_GUID, reason: 'Rule 3' }),
      });
      expect(response.status).toBe(200);
    } finally {
      await app.close();
    }
    expect(events).toEqual(['kicked: Kicked Survivor: Rule 3 (by mona)']);
  });

  it('records each change once with its user, and never a password, key or hook URL', async () => {
    const { call, cookie, store, events } = await setUp();
    const { content, revisions } = store.load();
    const mods = [{ id: '1559212036', name: 'cf', title: 'CF' }];
    await call('PUT', '/api/config/content', { revision: revisions.content, content: { ...content, mods } }, cookie);
    await call('PUT', '/api/config/content', { revision: store.load().revisions.content, content: { ...content, mods } }, cookie);
    await call('POST', '/api/rcon', { command: '#login admin-pass-1' }, cookie);
    await call('PUT', '/api/accounts', { steamApiKey: GOOD_KEY, adminPassword: '' }, cookie);
    const hook = await call('POST', '/api/hooks', { name: 'Team', kind: 'discord', url: 'https://hooks.test/api/webhooks/1/token-part', events: [], enabled: true }, cookie);
    const hookId = (hook.body as { id: string }).id;
    await call('PUT', `/api/hooks/${hookId}`, { name: 'Team', enabled: true }, cookie);
    await call('PUT', `/api/hooks/${hookId}`, { name: 'Crew' }, cookie);
    await call('DELETE', `/api/hooks/${hookId}`, undefined, cookie);
    await call('POST', '/api/updates/apply', undefined, cookie);
    await call('POST', '/api/users', { name: 'Mia', role: 'moderator', password: 'mia-pass-123' }, cookie);
    await call('PUT', '/api/users/mia', { role: 'moderator', password: 'mia-pass-456' }, cookie);
    await call('PUT', '/api/files/content', { path: 'profiles/notes.txt', content: 'x', revision: null }, cookie);
    await call('PUT', '/api/players/whitelist', [{ id: STEAM_ID, note: 'Friend' }], cookie);
    await call('PUT', '/api/players/priority', [STEAM_ID], cookie);
    await call('PUT', '/api/players/priority', [STEAM_ID], cookie);
    await call('PUT', '/api/account/password', { current: 'owner-pass-1', next: 'new-pass-123' }, cookie);

    expect(events).toEqual(
      [
        'Mods added: CF',
        'RCon command: #login (arguments hidden)',
        'Accounts changed: Steam Web API key set, admin password removed',
        'Hook added: Team',
        'Hook changed: Team, now Crew',
        'Hook removed: Crew',
        'Restart planned for the available updates',
        'User mia added as moderator',
        'User mia: password reset',
        'File created: profiles/notes.txt',
        'Whitelist changed: 1 added',
        'Priority queue changed: 1 added',
        'Own password changed',
      ].map((text) => `changed: ${text} (by boss)`),
    );
    expect(events.join('\n')).not.toMatch(/admin-pass|test-key|token-part|hooks\.test|mia-pass|new-pass/);
  });
});

describe('login throttling', () => {
  it('counts parallel attempts and limits each client address on its own', async () => {
    const { call } = await setUp();
    const attempts = await Promise.all(Array.from({ length: 15 }, () => call('POST', '/api/login', { name: 'boss', password: 'wrong-pass' }, { from: '10.0.0.1' })));
    expect(attempts.filter((attempt) => attempt.status === 401)).toHaveLength(10);
    expect(attempts.filter((attempt) => attempt.status === 429)).toHaveLength(5);
    expect((await call('POST', '/api/login', OWNER, { from: '10.0.0.1' })).status).toBe(429);
    // Someone else is not locked out.
    expect((await call('POST', '/api/login', OWNER, { from: '10.0.0.2' })).status).toBe(200);
  });

  it('limits each name on its own, so behind one proxy a name under attack does not lock out the others', async () => {
    const { call, signedIn } = await setUp();
    await signedIn('mia', 'admin');
    for (let attempt = 0; attempt < 10; attempt++) await call('POST', '/api/login', { name: 'boss', password: 'wrong-pass' }, { from: '10.0.0.1' });
    expect((await call('POST', '/api/login', OWNER, { from: '10.0.0.1' })).status).toBe(429);
    expect((await call('POST', '/api/login', { name: 'MIA', password: 'mia-pass-123' }, { from: '10.0.0.1' })).status).toBe(200);
  });

  // Each wrong password costs a full password hash, a hundred of them take a few seconds.
  it('has a ceiling for all addresses together, and says so in the log once', { timeout: 30_000 }, async () => {
    const { call, logs } = await setUp();
    for (let client = 0; client < 10; client++) {
      await Promise.all(Array.from({ length: 10 }, () => call('POST', '/api/login', { name: 'boss', password: 'wrong-pass' }, { from: `10.0.1.${client}` })));
    }
    expect((await call('POST', '/api/login', OWNER, { from: '10.0.2.1' })).status).toBe(429);
    expect((await call('POST', '/api/login', OWNER, { from: '10.0.2.2' })).status).toBe(429);
    expect(logs.history().filter((entry) => entry.text.startsWith('Sign-ins refused for a few minutes'))).toHaveLength(1);
  });
});

describe('HTTP hardening', () => {
  it('refuses state-changing requests from other sites, but not non-browser clients', async () => {
    const { call, cookie } = await setUp();
    const post = (headers: Record<string, string>) => call('POST', '/api/logout', undefined, { cookie, headers });
    expect((await post({ 'sec-fetch-site': 'same-site' })).status).toBe(403);
    expect((await post({ 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await post({ origin: 'https://evil.example', host: 'manager.example' })).status).toBe(403);
    expect((await post({ origin: 'https://manager.example', host: 'manager.example' })).status).toBe(200);
    expect((await post({ 'sec-fetch-site': 'same-origin' })).status).toBe(200);
    expect((await post({})).status).toBe(200);
    // The login too: a foreign page cannot sign the browser in.
    expect((await call('POST', '/api/login', OWNER, { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    expect((await call('GET', '/api/accounts', undefined, { cookie, headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(200);
  });

  it('sends security headers and serves the app only for page addresses', async () => {
    const { call } = manager();
    const health = await call('GET', '/api/health');
    expect(health.headers).toMatchObject({ 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
    const policy = String(health.headers['content-security-policy']);
    for (const part of ["default-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'", 'https://images.steamusercontent.com']) {
      expect(policy).toContain(part);
    }

    const page = await call('GET', '/');
    expect(page).toMatchObject({ status: 200, body: '<div id="root"></div>' });
    expect(page.headers['content-security-policy']).toBe(policy);
    expect((await call('GET', '/overview')).status).toBe(200);
    expect((await call('GET', '/assets/app.js')).status).toBe(200);
    expect((await call('GET', '/assets/missing.js')).status).toBe(404);
    expect((await call('GET', '/favicon.ico')).status).toBe(404);
  });

  it('keeps internal error details in the log', async () => {
    const { call, cookie, logs } = await setUp();
    // The event log is a stub without methods here: the route fails inside.
    const failed = await call('GET', '/api/events', undefined, cookie);
    expect(failed).toMatchObject({ status: 500, body: { error: 'Internal error, see the manager log' } });
    expect(logs.history().some((entry) => entry.text.startsWith('HTTP error in GET /api/events: TypeError'))).toBe(true);
  });

  it('limits request bodies, small where no session is needed', async () => {
    const { call, cookie, store } = await setUp();
    expect((await call('POST', '/api/login', { name: 'boss', password: 'x'.repeat(20_000) })).status).toBe(413);
    const { instance, revisions } = store.load();
    const large = { revision: revisions.instance, instance: { ...instance, name: 'x'.repeat(2_000_000) } };
    expect((await call('PUT', '/api/config/instance', large, cookie)).status).toBe(413);
    // A large config file still fits.
    expect((await call('PUT', '/api/files/content', { path: 'profiles/big.txt', content: 'x'.repeat(3_000_000), revision: null }, cookie)).status).toBe(200);
  });
});

describe('config saves', () => {
  it('refuses a save based on an outdated revision', async () => {
    const { call, cookie, store, dir } = await setUp();
    const { instance, content, revisions } = store.load();

    expect((await call('PUT', '/api/config/instance', instance, cookie)).status).toBe(400);
    const saved = await call('PUT', '/api/config/instance', { revision: revisions.instance, instance: { ...instance, name: 'First' } }, cookie);
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ instance: { name: 'First' }, revisions: { content: revisions.content } });
    expect((saved.body as { revisions: typeof revisions }).revisions.instance).not.toBe(revisions.instance);

    // A second browser still holds the first revision.
    const stale = await call('PUT', '/api/config/instance', { revision: revisions.instance, instance: { ...instance, name: 'Second' } }, cookie);
    expect(stale).toMatchObject({ status: 409, body: { stale: true } });
    expect(store.load().instance.name).toBe('First');

    // An edit on disk counts as well.
    fs.appendFileSync(path.join(dir, 'content/content.yaml'), '# edited by hand\n');
    expect((await call('PUT', '/api/config/content', { revision: revisions.content, content }, cookie)).status).toBe(409);
    expect((await call('PUT', '/api/config/content', { revision: store.load().revisions.content, content }, cookie)).status).toBe(200);
  });

  it('names a file broken on disk to the config page, while the rest of the manager goes on with its last valid version', async () => {
    const { call, cookie, store, dir } = await setUp();
    const { instance, revisions } = store.load();
    // Broken YAML: a key given twice.
    fs.appendFileSync(path.join(dir, 'instance.yaml'), 'maxPlayers: 1000\n');
    expect(store.load().instance).toEqual(instance);
    expect(await call('GET', '/api/config', undefined, cookie)).toMatchObject({
      status: 422,
      body: { error: expect.stringMatching(/^instance\.yaml is not valid: Map keys must be unique/) },
    });
    // A save based on the version the page showed before is stale; reloading shows the problem above.
    expect(await call('PUT', '/api/config/instance', { revision: revisions.instance, instance }, cookie)).toMatchObject({ status: 409, body: { stale: true } });
  });
});

describe('hooks', () => {
  it('refuses URLs of this machine and private networks unless ALLOW_PRIVATE_HOOKS is set', async () => {
    const refusing = manager('', false, false);
    const { cookie } = await refusing.call('POST', '/api/setup', { ...SETUP, code: refusing.code });
    const add = (url: string) => refusing.call('POST', '/api/hooks', { name: 'Team', kind: 'webhook', url, events: [], enabled: true }, cookie!);
    for (const url of ['http://127.0.0.1:8090/start', 'http://localhost/', 'http://10.1.2.3/', 'http://192.168.0.5/', 'http://169.254.169.254/', 'http://[::1]/', 'http://[::ffff:10.0.0.1]/']) {
      expect(await add(url)).toMatchObject({ status: 400, body: { error: expect.stringContaining('ALLOW_PRIVATE_HOOKS') } });
    }
    expect((await add('http://name.invalid/')).body).toEqual({ error: 'name.invalid cannot be resolved' });
    const created = await add('https://93.184.215.14/hook');
    expect(created.status).toBe(200);
    expect((await refusing.call('PUT', `/api/hooks/${created.body.id}`, { url: 'http://127.0.0.1/' }, cookie!)).status).toBe(400);

    const allowing = await setUp();
    const local = await allowing.call('POST', '/api/hooks', { name: 'Local', kind: 'webhook', url: 'http://127.0.0.1/', events: [], enabled: true }, allowing.cookie);
    expect(local.status).toBe(200);
  });

  const HOOK_URL = 'https://hooks.test/api/webhooks/1/token-part';

  it('takes URLs and secrets in but never sends them out', async () => {
    const { call, cookie, dir, hookRequests } = await setUp();
    const input = { name: 'Team', kind: 'webhook', url: HOOK_URL, events: ['player-killed', 'crashed', 'crashed'], enabled: true, secret: 'shh' };
    expect((await call('POST', '/api/hooks', { ...input, url: 'ftp://hooks.test/x' }, cookie)).status).toBe(400);
    expect((await call('POST', '/api/hooks', { ...input, events: ['nope'] }, cookie)).status).toBe(400);

    const created = await call('POST', '/api/hooks', input, cookie);
    const id = (created.body as { id: string }).id;
    const view = { id, name: 'Team', kind: 'webhook', host: 'hooks.test', events: ['crashed', 'player-killed'], enabled: true, secretSet: true, status: false, last: null };
    expect(created.body).toEqual(view);

    // Left-out fields stay as they are.
    expect((await call('PUT', `/api/hooks/${id}`, { name: 'Renamed', enabled: false }, cookie)).body).toEqual({ ...view, name: 'Renamed', enabled: false });
    const stored = fs.readFileSync(path.join(dir, 'hooks.json'), 'utf8');
    expect(stored).toContain(HOOK_URL);
    expect(stored).toContain('shh');

    const tested = await call('POST', `/api/hooks/${id}/test`, undefined, cookie);
    expect(tested.body).toEqual({ at: expect.any(String), ok: true, detail: 'HTTP 204' });
    expect(hookRequests.map((request) => request.url)).toEqual([HOOK_URL]);
    expect(JSON.parse(hookRequests[0]!.body)).toMatchObject({ event: 'test', instance: 'Test' });

    const listed = await call('GET', '/api/hooks', undefined, cookie);
    expect(listed.body).toEqual([{ ...view, name: 'Renamed', enabled: false, last: tested.body }]);
    expect(JSON.stringify(listed.body)).not.toMatch(/token-part|shh/);

    expect((await call('DELETE', `/api/hooks/${id}`, undefined, cookie)).status).toBe(200);
    expect((await call('DELETE', `/api/hooks/${id}`, undefined, cookie)).status).toBe(404);
    expect((await call('GET', '/api/hooks', undefined, cookie)).body).toEqual([]);
  });
});

describe('players', () => {
  it('kicks and messages only the player the slot still holds', async () => {
    const { call, cookie, rcon, events } = await setUp();
    expect(await call('POST', '/api/players/0/kick', { guid: 'another-guid', reason: 'x' }, cookie)).toMatchObject({ status: 409 });
    expect(await call('POST', '/api/players/1/kick', { guid: PLAYER_GUID }, cookie)).toMatchObject({ status: 409 });
    expect(rcon).toEqual(['players', 'players']);

    expect((await call('POST', '/api/players/0/kick', { guid: PLAYER_GUID, reason: ' Rule 3 ' }, cookie)).status).toBe(200);
    expect(rcon.at(-1)).toBe('kick 0 Rule 3');
    expect(events).toEqual(['kicked: Kicked Survivor: Rule 3 (by boss)']);
    expect((await call('POST', '/api/players/0/kick', { reason: 'x' }, cookie)).status).toBe(400);

    expect((await call('POST', '/api/players/0/message', { guid: PLAYER_GUID, message: 'Hi\nthere' }, cookie)).status).toBe(200);
    expect(rcon.at(-1)).toBe('say 0 Hi there');
    expect((await call('POST', '/api/players/message', { message: 'Welcome to {serverName}' }, cookie)).status).toBe(200);
    expect(rcon.at(-1)).toBe('say -1 Welcome to Test Server');
  });

  it('bans by GUID or Steam64 ID, online players in their slot, and unbans only the entry still listed', async () => {
    const { call, cookie, rcon, events } = await setUp();
    expect((await call('GET', '/api/players/bans', undefined, cookie)).body).toEqual([
      { index: 0, kind: 'guid', id: OTHER_GUID, minutesLeft: null, reason: 'Cheating', name: 'Cheater' },
      { index: 1, kind: 'ip', id: '10.0.0.9', minutesLeft: 120, reason: 'Spam', name: null },
    ]);

    expect((await call('POST', '/api/players/bans', { player: PLAYER_GUID, minutes: 60, reason: 'Spam' }, cookie)).status).toBe(200);
    expect(rcon.slice(-2)).toEqual(['ban 0 60 Spam', 'writeBans']);
    expect((await call('POST', '/api/players/bans', { player: STEAM_ID, minutes: 0, reason: '' }, cookie)).status).toBe(200);
    expect(rcon.slice(-2)).toEqual([`addBan ${battlEyeGuid(STEAM_ID)} 0`, 'writeBans']);
    expect((await call('POST', '/api/players/bans', { player: 'someone', minutes: 0, reason: '' }, cookie)).status).toBe(400);
    expect(events).toEqual([`banned: Banned ${PLAYER_GUID} for 1 hour: Spam (by boss)`, `banned: Banned ${battlEyeGuid(STEAM_ID)} permanently (by boss)`]);

    expect((await call('DELETE', `/api/players/bans/1?id=${OTHER_GUID}`, undefined, cookie)).status).toBe(409);
    expect((await call('DELETE', `/api/players/bans/0?id=${OTHER_GUID}`, undefined, cookie)).status).toBe(200);
    expect(rcon.slice(-2)).toEqual(['removeBan 0', 'writeBans']);
    expect(events.at(-1)).toBe('unbanned: Unbanned Cheater (by boss)');
  });

  it('edits the whitelist, turns it on and edits the priority queue', async () => {
    const { call, cookie, store, server } = await setUp();
    expect((await call('PUT', '/api/players/whitelist', [{ id: STEAM_ID, note: 'Friend' }], cookie)).body).toEqual({
      enabled: false,
      entries: [{ id: expect.stringMatching(/^[\w-]{43}=$/), note: 'Friend', steam64: STEAM_ID }],
    });
    expect((await call('PUT', '/api/players/whitelist', [{ id: 'nope', note: '' }], cookie)).status).toBe(400);
    expect((await call('PUT', '/api/players/whitelist/enabled', { enabled: true }, cookie)).body).toMatchObject({ enabled: true });
    expect(store.load().content.settings.enableWhitelist).toBe(1);
    expect(server.restartNotes).toBe(1);
    expect((await call('PUT', '/api/players/whitelist/enabled', { enabled: true }, cookie)).body).toMatchObject({ enabled: true });
    expect(server.restartNotes).toBe(1);
    expect((await call('PUT', '/api/players/priority', [STEAM_ID, STEAM_ID], cookie)).body).toEqual([STEAM_ID]);
    expect((await call('GET', '/api/players/priority', undefined, cookie)).body).toEqual([STEAM_ID]);
  });

  it('switches the whitelist through its entry however it is spelled, and only in a content.yaml that is valid on disk', async () => {
    const { call, cookie, store, dir } = await setUp();
    store.saveContent({ ...store.load().content, settings: { EnableWhitelist: 1, disableVoN: 0 } });
    expect((await call('GET', '/api/players/whitelist', undefined, cookie)).body).toMatchObject({ enabled: true });
    expect(await call('PUT', '/api/players/whitelist/enabled', { enabled: false }, cookie)).toMatchObject({ status: 200, body: { enabled: false } });
    expect(Object.entries(store.load().content.settings)).toEqual([['EnableWhitelist', 0], ['disableVoN', 0]]);

    // A hand edit that broke the file stays for its author to fix; the last valid version does not replace it.
    const file = path.join(dir, 'content/content.yaml');
    fs.appendFileSync(file, 'mission: "../elsewhere"\n');
    const broken = fs.readFileSync(file, 'utf8');
    expect(await call('PUT', '/api/players/whitelist/enabled', { enabled: true }, cookie)).toMatchObject({
      status: 422,
      body: { error: expect.stringMatching(/^content\.yaml is not valid: /) },
    });
    expect(fs.readFileSync(file, 'utf8')).toBe(broken);
    expect((await call('GET', '/api/players/whitelist', undefined, cookie)).body).toMatchObject({ enabled: false });
  });
});

describe('config file syntax on save', () => {
  it('refuses XML and JSON that is not well-formed, unless saved anyway', async () => {
    const { call, cookie, dir } = await setUp();
    const save = (file: string, content: string, force?: boolean) => call('PUT', '/api/files/content', { path: file, content, force, revision: null }, cookie);

    expect(await save('profiles/test.xml', '<types>\n<type name="a">\n</types>')).toMatchObject({
      status: 422,
      body: { error: expect.stringMatching(/^Invalid XML\. Line \d+: /), line: expect.any(Number) },
    });
    expect(fs.existsSync(path.join(dir, 'server/profiles/test.xml'))).toBe(false);
    expect(await save('profiles/test.json', '{"a": }')).toMatchObject({ status: 422, body: { error: expect.stringContaining('Invalid JSON') } });

    expect((await save('profiles/test.xml', '<types>\n<type name="a">\n</types>', true)).status).toBe(200);
    expect(fs.readFileSync(path.join(dir, 'server/profiles/test.xml'), 'utf8')).toContain('<type name="a">');
    expect((await save('profiles/test.json', '{"a": 1}')).status).toBe(200);
    expect((await save('profiles/notes.txt', '<not xml')).status).toBe(200);
  });

  it('saves only over the version the editor loaded', async () => {
    const { call, cookie, dir } = await setUp();
    const file = path.join(dir, 'server/profiles/notes.txt');
    expect((await call('PUT', '/api/files/content', { path: 'profiles/notes.txt', content: 'v1', revision: null }, cookie)).status).toBe(200);
    expect(await call('PUT', '/api/files/content', { path: 'profiles/notes.txt', content: 'again', revision: null }, cookie)).toMatchObject({ status: 409 });
    const loaded = (await call('GET', '/api/files/content?path=profiles/notes.txt', undefined, cookie)).body as { content: string; revision: string };
    expect(loaded.content).toBe('v1');
    fs.writeFileSync(file, 'v2 by a mod');
    expect(await call('PUT', '/api/files/content', { path: 'profiles/notes.txt', content: 'mine', revision: loaded.revision }, cookie)).toMatchObject({
      status: 409,
      body: { stale: true },
    });
    const current = (await call('GET', '/api/files/content?path=profiles/notes.txt', undefined, cookie)).body as { revision: string };
    const saved = await call('PUT', '/api/files/content', { path: 'profiles/notes.txt', content: 'mine', revision: current.revision }, cookie);
    expect(saved).toMatchObject({ status: 200, body: { ok: true, revision: expect.any(String) } });
    expect(fs.readFileSync(file, 'utf8')).toBe('mine');
  });
});

describe('crash reports', () => {
  it('shows and downloads a report', async () => {
    const { call, cookie, crashes, dir } = await setUp();
    const profiles = path.join(dir, 'server/profiles');
    fs.mkdirSync(profiles, { recursive: true });
    const startedAt = new Date(Date.now() - 3_600_000);
    const old = path.join(profiles, 'DayZServer_x64_old.RPT');
    fs.writeFileSync(old, 'an earlier run');
    fs.utimesSync(old, new Date(startedAt.getTime() - 60_000), new Date(startedAt.getTime() - 60_000));
    fs.writeFileSync(path.join(profiles, 'DayZServer_x64_now.RPT'), Array.from({ length: 400 }, (_, index) => `line ${index}`).join('\n'));
    fs.writeFileSync(path.join(profiles, 'crash_2026-12-01_10-00-00.log'), 'Access violation ```');
    fs.writeFileSync(path.join(profiles, 'DayZServer_x64.mdmp'), 'dump');
    const name = crashes.record(startedAt.toISOString(), { code: null, signal: 'SIGSEGV', at: new Date().toISOString(), startedAt: startedAt.toISOString() })!;

    const report = await call('GET', `/api/crashes/${name}`, undefined, cookie);
    expect(report.headers['content-type']).toContain('text/markdown');
    const text = String(report.body);
    for (const part of ['- Uptime: 1 h 0 min', '- Exit: signal SIGSEGV', '- Game build: 100', '- Mission: empty.sahrani', 'CF (@cf, 1559212036)', 'line 100\n', 'line 399', 'Access violation', '- DayZServer_x64.mdmp']) {
      expect(text).toContain(part);
    }
    expect(text).not.toContain('line 99\n');
    expect(text).not.toContain('an earlier run');
    expect(text).toContain('````text\nAccess violation ```\n````');

    const file = await call('GET', `/api/crashes/${name}/download`, undefined, cookie);
    expect(file.headers['content-disposition']).toBe(`attachment; filename="${name}"`);
    expect((await call('GET', '/api/crashes/..%2Fsecrets.json', undefined, cookie)).status).toBe(404);
  });
});

describe('log files', () => {
  it('lists, reads, searches and downloads the game logs', async () => {
    const { call, cookie, dir } = await setUp();
    fs.mkdirSync(path.join(dir, 'server/profiles'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'server/profiles/DayZServer_x64_1.RPT'), 'first\nSecond match\nthird\n');
    fs.writeFileSync(path.join(dir, 'server/error_1.log'), 'error\n');
    fs.writeFileSync(path.join(dir, 'server/secret.txt'), 'secret');

    const list = await call('GET', '/api/logs', undefined, cookie);
    expect((list.body as { name: string }[]).map((file) => file.name).sort()).toEqual(['DayZServer_x64_1.RPT', 'error_1.log']);
    expect((await call('GET', '/api/logs/DayZServer_x64_1.RPT?limit=12', undefined, cookie)).body).toEqual({ lines: ['third'], start: 19, end: 25, size: 25 });
    expect((await call('GET', '/api/logs/DayZServer_x64_1.RPT?before=19', undefined, cookie)).body).toMatchObject({ lines: ['first', 'Second match'], start: 0 });
    expect((await call('GET', '/api/logs/DayZServer_x64_1.RPT/search?q=MATCH', undefined, cookie)).body).toEqual({
      hits: [{ line: 2, text: 'Second match' }],
      truncated: false,
    });
    const file = await call('GET', '/api/logs/error_1.log/download', undefined, cookie);
    expect(file).toMatchObject({ status: 200, body: 'error\n' });
    expect(file.headers['content-disposition']).toBe('attachment; filename="error_1.log"');

    expect((await call('GET', '/api/logs/secret.txt', undefined, cookie)).status).toBe(404);
    expect((await call('GET', '/api/logs/..%2Fsecret.txt/download', undefined, cookie)).status).toBe(404);
    expect((await call('GET', '/api/logs/error_1.log/search?q=', undefined, cookie)).status).toBe(400);
    expect((await call('GET', '/api/logs/error_1.log?limit=0', undefined, cookie)).status).toBe(400);
    expect((await call('GET', '/api/logs', undefined)).status).toBe(401);
  });
});

describe('metrics', () => {
  it('answers each range in buckets, with the disk', async () => {
    const { call, cookie } = await setUp();
    const day = await call('GET', '/api/metrics?range=24h', undefined, cookie);
    expect(day.body).toMatchObject({ disk: { free: expect.any(Number), total: expect.any(Number), low: expect.any(Boolean) }, memoryTotal: null });
    expect((day.body as { samples: unknown[] }).samples).toHaveLength(288);
    expect((await call('GET', '/api/metrics', undefined, cookie)).body).toMatchObject({ samples: expect.any(Array) });
    expect((await call('GET', '/api/metrics?range=2d', undefined, cookie)).status).toBe(400);
  });
});

describe('economy', () => {
  const CORE = '<economycore>\n\t<ce folder="extra">\n\t\t<file name="Cars.xml" type="types" />\n\t</ce>\n</economycore>\n';
  const TYPES = '<types><type name="Rifle"><nominal>1</nominal></type></types>';

  it('adds, lists and removes economy files, never in place of an existing one', async () => {
    const { call, cookie, dir, store, server, events, signedIn } = await setUp();
    const mission = path.join(dir, 'server/mpmissions', store.load().content.mission);
    fs.mkdirSync(path.join(mission, 'extra'), { recursive: true });
    fs.writeFileSync(path.join(mission, 'cfgeconomycore.xml'), CORE);
    fs.writeFileSync(path.join(mission, 'extra/Cars.xml'), TYPES);
    const { content, revisions } = store.load();
    await call('PUT', '/api/config/content', { revision: revisions.content, content: { ...content, mods: [{ id: '1', name: 'guns', title: 'Guns' }] } }, cookie);
    fs.mkdirSync(path.join(dir, 'workshop/1/Extras'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'workshop/1/Extras/types.xml'), TYPES);
    events.length = 0;
    server.restartNotes = 0;

    const overview = await call('GET', '/api/economy', undefined, cookie);
    expect(overview.body).toEqual({
      mods: [{ id: '1', title: 'Guns', folder: 'mods/guns', files: [], shipped: [{ path: 'Extras/types.xml', type: 'types' }] }],
      misc: { folder: 'misc', files: [] },
      unsorted: [{ folder: 'extra', files: [expect.objectContaining({ name: 'Cars.xml', entries: 1 })] }],
      vanilla: { references: [], missing: [] },
    });

    expect((await call('POST', '/api/economy/mods/1/files', { path: 'Extras/types.xml' }, cookie)).body).toEqual({ type: 'types' });
    expect((await call('POST', '/api/economy/mods/1/files', { path: 'Extras/types.xml' }, cookie)).status).toBe(409);
    expect((await call('POST', '/api/economy/files', { modId: '1', name: 'types.xml', content: TYPES }, cookie)).status).toBe(409);
    expect((await call('POST', '/api/economy/files', { modId: null, name: 'Cars.xml', content: TYPES }, cookie)).body).toEqual({ type: 'types' });
    expect((await call('POST', '/api/economy/files', { folder: 'extra', name: 'Boats.xml', content: TYPES }, cookie)).status).toBe(400);
    expect((await call('POST', '/api/economy/folders/move', { from: 'extra', modId: null }, cookie)).status).toBe(409);
    expect((await call('DELETE', '/api/economy/files?folder=misc&name=Cars.xml', undefined, cookie)).status).toBe(200);
    expect((await call('POST', '/api/economy/folders/move', { from: 'extra', modId: null }, cookie)).body).toEqual({ folder: 'misc', count: 1 });
    expect((await call('POST', '/api/economy/folders/move', { from: 'misc', modId: '1' }, cookie)).body).toEqual({ folder: 'mods/guns', count: 1 });
    expect(fs.existsSync(path.join(mission, 'mods/guns/Cars.xml'))).toBe(true);
    expect((await call('POST', '/api/economy/vanilla', undefined, cookie)).status).toBe(409);

    expect(events).toEqual(
      [
        'Economy file added from Guns: types.xml',
        'Economy file added: misc/Cars.xml',
        'Economy file removed: misc/Cars.xml',
        'Economy folder extra moved to misc',
        'Economy folder misc moved to mods/guns',
      ].map((text) => `changed: ${text} (by boss)`),
    );
    expect(server.restartNotes).toBe(5);
    expect((await call('GET', '/api/economy', undefined, await signedIn('mona', 'moderator'))).status).toBe(403);
  });
});
