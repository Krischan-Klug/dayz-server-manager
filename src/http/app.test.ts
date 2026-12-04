import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { HTTPMethods } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountStore } from '../accounts.js';
import { ConfigFiles } from '../config/files.js';
import { ConfigStore } from '../config/store.js';
import { CrashReports } from '../crashes.js';
import { Backups } from '../data/backups.js';
import { Packages } from '../data/packages.js';
import { Economy } from '../economy/economy.js';
import { HttpError } from '../errors.js';
import { EventLog } from '../events.js';
import type { Fetch } from '../fetch.js';
import type { ServerSnapshot } from '../hooks/format.js';
import { Hooks } from '../hooks/hooks.js';
import { HookStore } from '../hooks/store.js';
import { LogFiles } from '../logfiles.js';
import { LogBus } from '../logs.js';
import { Maintenance } from '../maintenance/maintenance.js';
import { UpdateWatcher } from '../maintenance/updates.js';
import { Metrics } from '../metrics.js';
import { AccessLists } from '../players/access.js';
import { Announcer } from '../players/announcer.js';
import { Bans } from '../players/bans.js';
import { battlEyeGuid } from '../players/ids.js';
import { KnownPlayers } from '../players/known.js';
import { PlayerTracker } from '../players/tracker.js';
import { ServerController } from '../server/controller.js';
import { DEFAULT_INSTANCE } from '../shared/defaults.js';
import type { Role } from '../shared/roles.js';
import type { Backup, ConfigPackage, ConfigState, Origin, ServerAction, SetupRequest, Status } from '../shared/types.js';
import { SteamGuardRequired } from '../steam/steamcmd.js';
import type { Workshop } from '../steam/workshop.js';
import { ECONOMY_CORE as CORE, entriesOf, FakeRunner, tempDir, typesXml } from '../testing.js';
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

/** What every manager of these tests is built on: the real stores, config files, event history and archives in a temp folder. */
function foundation(envPassword: string) {
  const dir = tempDir();
  const accounts = new AccountStore(path.join(dir, 'secrets.json'));
  const users = new UserStore(path.join(dir, 'users.json'), envPassword);
  const store = new ConfigStore(path.join(dir, 'instance.yaml'), path.join(dir, 'content/content.yaml'), () => {});
  const serverDir = path.join(dir, 'server');
  const files = new ConfigFiles(serverDir, () => store.load().content.mission);
  const logs = new LogBus(1500, () => {});
  const eventLog = new EventLog(path.join(dir, 'events.jsonl'), () => {});
  /** Every recorded event with who it is by, oldest first */
  const events: string[] = [];
  eventLog.subscribe(({ type, text, by }) => events.push(`${type}: ${text}${by ? ` (by ${by})` : ''}`));
  const origin = (): Origin => ({
    instance: store.load().instance.name,
    mission: store.load().content.mission,
    gameBuild: '100',
    mods: [{ id: '1559212036', name: 'cf', title: 'CF' }],
  });
  const backups = new Backups({
    dir: path.join(dir, 'backups'),
    serverDir,
    origin,
    keep: () => store.load().instance.backup.keep,
    record: eventLog.record,
    log: (text) => logs.push('manager', text),
  });
  const packages = new Packages({
    store,
    serverDir,
    files,
    dir: path.join(dir, 'packages'),
    stagingDir: path.join(dir, 'staging'),
    origin,
    managerVersion: '1.2.3',
    record: eventLog.record,
  });
  const crashes = new CrashReports({ dir: path.join(dir, 'crashes'), serverDir, origin, log: () => {} });
  return { dir, serverDir, accounts, users, store, files, logs, eventLog, events, backups, packages, crashes };
}
type Foundation = ReturnType<typeof foundation>;

/** The controller and the restart coordinator of a manager, real or stand-ins. */
interface Game {
  controller: ServerController;
  maintenance: Maintenance;
}

/**
 * Stand-ins for the game, for everything that needs an answer from RCon: a running server that is
 * not installed, answers `players` and `bans`, and counts what it is asked to do.
 */
function standInGame() {
  const rcon: string[] = [];
  const actions: ServerAction[] = [];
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
  return {
    server,
    rcon,
    actions,
    controller: server as unknown as ServerController,
    maintenance: {
      act: async (action: ServerAction) => void actions.push(action),
      applyUpdates: () => ({ checking: false }),
    } as unknown as Maintenance,
  };
}

const attached: ServerController[] = [];
afterEach(() => attached.splice(0).forEach((controller) => controller.detach()));

/**
 * The real controller and restart coordinator on an in-memory runner, for everything that stops
 * and starts the game: the server is installed and stopped, and nothing answers RCon, so a game
 * that runs stays `starting`.
 */
function runnerGame({ dir, serverDir, store, accounts, logs, eventLog, backups, crashes }: Foundation) {
  fs.mkdirSync(serverDir, { recursive: true });
  fs.writeFileSync(path.join(serverDir, 'DayZServer'), '');
  const runner = new FakeRunner();
  /** A SteamCMD run waits for this, and with it the start it belongs to, so a test can look at an operation while it runs */
  let updateGate: Promise<void> | undefined;
  const steam = {
    configured: true,
    modDir: (id: string) => path.join(dir, 'workshop', id),
    installedBuild: () => '100',
    installedMods: () => new Map<string, number>(),
    latestBuild: async () => '100',
    update: async () => updateGate,
  };
  const controller = new ServerController({
    serverDir,
    // A port no game answers on.
    ports: { game: 2302, query: 2305, rcon: 1 },
    rconHost: '127.0.0.1',
    rconPassword: 'rcon',
    adminPassword: () => accounts.values.adminPassword,
    runner,
    store,
    steam,
    crashes,
    log: logs,
    record: eventLog.record,
    tracker: new PlayerTracker(),
    checkContent: () => [],
  });
  /** How far the coordinator's clock is ahead */
  let ahead = 0;
  const maintenance = new Maintenance({
    server: controller,
    backup: () => backups.duringRestart(controller),
    announcer: { broadcast: async () => {} },
    watcher: new UpdateWatcher({ steam, workshop: { details: async () => new Map() }, mods: () => [], downloadedAhead: () => false, busy: () => controller.busy, log: () => {} }),
    steam,
    settings: () => store.load().instance,
    log: () => {},
    record: eventLog.record,
    now: () => new Date(Date.now() + ahead),
  });
  controller.attach();
  attached.push(controller);
  return {
    runner,
    controller,
    maintenance,
    /** Lets the coordinator look at its plan as it will `minutes` from now, and do what is due by then. */
    planDue: (minutes: number) => {
      ahead += minutes * 60_000;
      return maintenance.tick();
    },
    /** Holds every SteamCMD run from now on until the returned function is called. */
    holdUpdates: () => {
      let release!: () => void;
      updateGate = new Promise<void>((resolve) => (release = resolve));
      return () => {
        updateGate = undefined;
        release();
      };
    },
  };
}

/** The app around a foundation and a game, with a fake Steam login check and Workshop, and how the tests call it. */
function serve({ dir, serverDir, accounts, users, store, files, logs, eventLog, backups, packages, crashes }: Foundation, game: Game, envPassword: string, secureCookies: boolean, allowPrivateHooks: boolean) {
  const { controller, maintenance } = game;
  const known = new KnownPlayers(path.join(dir, 'players.json'), () => {});
  known.seen({ slot: 3, name: 'Cheater', guid: OTHER_GUID });
  const steamChecks: string[] = [];
  let steamFailure: string | null = null;
  /** Steam Guard is on for the account: a check without a code is refused */
  let steamGuard = false;
  const guardCodes: (string | undefined)[] = [];
  /** A Steam check waits for this, so a test can look at it while it runs */
  let steamGate: Promise<void> | undefined;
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
      setupOpen: () => !accounts.isSetUp && !users.hasBuiltIn,
      log: (text) => logs.push('manager', text),
    }),
    users,
    trustProxy: false,
    secureCookies,
    accounts,
    store,
    steam: {
      installed: true,
      checkLogin: async ({ username, guardCode }, progress) => {
        steamChecks.push(username);
        guardCodes.push(guardCode);
        progress?.({ kind: 'login' });
        await steamGate;
        if (steamGuard && !guardCode) throw new SteamGuardRequired('Steam Guard is on for this account');
        if (steamFailure) throw new Error(steamFailure);
      },
    },
    workshop: {
      checkKey: async (key: string) => {
        if (key !== GOOD_KEY) throw new HttpError(422, 'Steam rejected the Steam Web API key');
      },
    } as unknown as Workshop,
    controller,
    maintenance,
    files,
    economy: new Economy(files, () => store.load().content, (id) => path.join(dir, 'workshop', id)),
    packages,
    events: eventLog,
    hooks: new Hooks({ store: new HookStore(path.join(dir, 'hooks.json')), instance: () => 'Test', server: () => SNAPSHOT, log: () => {}, fetch: hookFetch }),
    backups,
    crashes,
    players: {
      announcer: new Announcer({ command: (command) => controller.command(command), settings: () => store.load().instance, playersOnline: () => 1, nextRestart: () => null }),
      known,
      bans: new Bans(serverDir, controller),
      access: new AccessLists(serverDir),
    },
    log: logs,
    logFiles: new LogFiles(serverDir, () => null),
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
  const code = /Setup code: (\w+)/.exec(logs.retained().find((entry) => entry.text.startsWith('Setup code'))?.text ?? '')?.[1];

  /** A Buffer is sent as an archive upload. */
  const call = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object | string, cookie?: string | CallOptions) => {
    const options = typeof cookie === 'object' ? cookie : { cookie };
    const headers = {
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...(Buffer.isBuffer(payload) ? { 'content-type': 'application/gzip' } : {}),
      ...options.headers,
    };
    const response = await app.inject({ method, url, payload, headers, remoteAddress: options.from });
    const setCookie = response.headers['set-cookie'];
    const json = response.headers['content-type']?.toString().startsWith('application/json');
    return {
      status: response.statusCode,
      body: json ? response.json() : response.body,
      /** The body as it was sent, for downloads */
      raw: response.rawPayload,
      headers: response.headers,
      cookie: typeof setCookie === 'string' ? setCookie.split(';')[0] : undefined,
      setCookie,
    };
  };
  const login = async (name: string, password: string, from?: string) => (await call('POST', '/api/session', { name, password }, { from })).cookie;

  return {
    app,
    code,
    hookRequests,
    steamChecks,
    call,
    login,
    failSteam: (message: string | null) => (steamFailure = message),
    /** Steam Guard is on for the account from now on */
    guardSteam: () => (steamGuard = true),
    guardCodes,
    /** Holds every Steam check from now on until the returned function is called. */
    holdSteam: () => {
      let release!: () => void;
      steamGate = new Promise<void>((resolve) => (release = resolve));
      return release;
    },
  };
}

/** A manager around the stand-in game. */
function manager(envPassword = '', secureCookies = false, allowPrivateHooks = true) {
  const base = foundation(envPassword);
  const game = standInGame();
  return { ...base, ...game, ...serve(base, game, envPassword, secureCookies, allowPrivateHooks) };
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

/** Does the first-run setup of a manager: the owner's session, a named server and an in-game admin password. */
async function ownedBy<M extends Foundation & ReturnType<typeof serve>>(instance: M) {
  const { cookie } = await instance.call('POST', '/api/setup', { ...SETUP, code: instance.code });
  instance.accounts.update({ adminPassword: 'admin-pass-1' });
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

/** A manager that is set up, around the stand-in game. */
const setUp = (envPassword = '', secureCookies = false) => ownedBy(manager(envPassword, secureCookies));

/**
 * A manager that is set up, around the real controller on an in-memory runner: an installed server
 * with a mission, a world, profiles/ and access lists, stopped until a test starts it. Paths of
 * the file helpers are relative to the server folder.
 */
async function liveSetUp() {
  const base = foundation('');
  const game = runnerGame(base);
  const instance = await ownedBy({ ...base, ...game, ...serve(base, game, '', false, true) });
  const { store, serverDir, call, cookie, events, runner } = instance;
  // No start on boot and no schedule: the game runs and restarts only when a test asks.
  store.saveInstance({ ...store.load().instance, autoStart: false, restart: { ...store.load().instance.restart, times: [] } });
  const at = (file: string) => path.join(serverDir, file);
  const put = (file: string, content: string | Buffer) => {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), content);
  };
  const mission = `mpmissions/${store.load().content.mission}`;
  put(`${mission}/init.c`, 'init v1');
  put(`${mission}/storage_1/players.db`, 'players v1');
  put(`${mission}/storage_1/data/events.bin`, 'world v1');
  put('profiles/Mod/config.json', 'mod v1');
  put('ban.txt', 'bans v1');
  runner.connect();

  const status = async () => (await call('GET', '/api/status', undefined, cookie)).body as Status;
  /** Waits until the operation a request set off is over; answers with the status after it. */
  const idle = () =>
    vi.waitFor(
      async () => {
        const now = await status();
        expect(now.busy).toBe(false);
        return now;
      },
      { timeout: 20_000 },
    );
  /** Sends a request that answers 202 and waits for the operation it set off. */
  const run = async (url: string, payload?: object, as = cookie) => {
    expect(await call('POST', url, payload, as)).toMatchObject({ status: 202, body: { ok: true } });
    return idle();
  };
  return {
    ...instance,
    mission,
    world: `${mission}/storage_1`,
    at,
    put,
    text: (file: string) => fs.readFileSync(at(file), 'utf8'),
    exists: (file: string) => fs.existsSync(at(file)),
    status,
    idle,
    run,
    /** Starts the game and forgets the event of that. */
    start: async () => {
      expect(await run('/api/server/start')).toMatchObject({ state: 'starting' });
      events.length = 0;
    },
    backupList: async () => (await call('GET', '/api/backups', undefined, cookie)).body as Backup[],
    packageList: async () => (await call('GET', '/api/packages', undefined, cookie)).body as ConfigPackage[],
  };
}

describe('first-run setup', () => {
  it('is open to whoever has the setup code from the log when UI_PASSWORD is not set, and closes once done', async () => {
    const { call, actions, events, store, steamChecks, users, code, logs, dir } = manager();
    expect(code).toMatch(/^[0-9a-f]{10}$/);
    expect((await call('GET', '/api/session')).body).toEqual({ user: null, setupRequired: true, builtInOwner: false, version: '1.2.3' });
    expect((await call('GET', '/api/config')).status).toBe(401);
    expect((await call('GET', '/api/setup')).body).toEqual({ codeRequired: true, serverInstalled: false, steamcmdInstalled: true });
    // Loading the wizard prints the same code again.
    expect(logs.retained().filter((entry) => entry.text.includes(`Setup code: ${code}`))).toHaveLength(2);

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
    expect(installed.accounts.summary().steamPassword).toBe(false);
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
    const { call, login, accounts, users, code } = manager('env-pass-123');
    // No setup code: only the built-in owner can do the setup.
    expect(code).toBeUndefined();
    expect((await call('GET', '/api/session')).body).toEqual({ user: null, setupRequired: true, builtInOwner: true, version: '1.2.3' });
    expect((await call('GET', '/api/setup')).status).toBe(401);
    expect((await call('POST', '/api/setup', SETUP)).status).toBe(401);

    const cookie = await login('Owner', 'env-pass-123');
    expect((await call('GET', '/api/setup', undefined, cookie)).body).toMatchObject({ codeRequired: false });
    const { owner: _, ...withoutOwner } = SETUP;
    expect((await call('POST', '/api/setup', withoutOwner, cookie)).status).toBe(200);
    expect(accounts.summary()).toMatchObject({ steamUsername: 'steam_user' });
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
    const { call, cookie, accounts, steamChecks, failSteam } = await setUp();

    failSteam('Steam login failed: wrong account name or password');
    expect((await call('PATCH', '/api/accounts', { steam: { username: 'other_user', password: 'other-pass' } }, cookie)).status).toBe(422);
    expect(accounts.values.steamUsername).toBe('steam_user');

    // What SteamCMD could take for commands never reaches it.
    expect((await call('PATCH', '/api/accounts', { steam: { username: 'user +quit', password: 'x' } }, cookie)).status).toBe(400);
    expect((await call('PATCH', '/api/accounts', { steam: { username: 'other_user', password: 'a"b' } }, cookie)).status).toBe(400);

    failSteam(null);
    const saved = await call('PATCH', '/api/accounts', { steam: { username: 'other_user', password: 'other-pass' }, adminPassword: '' }, cookie);
    expect(saved.body).toMatchObject({ steamUsername: 'other_user', adminPassword: false });
    expect(steamChecks.at(-1)).toBe('other_user');
    expect(accounts.values).toMatchObject({ steamUsername: 'other_user', steamPassword: 'other-pass', adminPassword: '' });

    expect((await call('PATCH', '/api/accounts', { steamApiKey: 'test-key-rejected' }, cookie)).status).toBe(422);
    expect((await call('PATCH', '/api/accounts', { steamApiKey: GOOD_KEY }, cookie)).body).toMatchObject({ steamApiKey: true });
    expect((await call('PATCH', '/api/accounts', { steamApiKey: '' }, cookie)).body).toMatchObject({ steamApiKey: false });
  });

  it('asks for a Steam Guard code once, checks with it, and never saves it', async () => {
    const { call, cookie, accounts, guardSteam, guardCodes } = await setUp();
    guardSteam();
    const account = { username: 'other_user', password: 'other-pass' };

    const asked = await call('PATCH', '/api/accounts', { steam: account }, cookie);
    expect(asked).toMatchObject({ status: 422, body: { error: 'Steam Guard is on for this account', guardRequired: true } });
    expect(accounts.values.steamUsername).toBe('steam_user');

    // With a code the check goes through (the stand-in takes any code); the code is trimmed on the way.
    const saved = await call('PATCH', '/api/accounts', { steam: { ...account, guardCode: ' AB12C ' } }, cookie);
    expect(saved.status).toBe(200);
    expect(guardCodes.at(-1)).toBe('AB12C');
    expect(accounts.values).toMatchObject({ steamUsername: 'other_user', steamPassword: 'other-pass' });
    expect(JSON.stringify(accounts.values)).not.toContain('AB12C');
    expect((await call('GET', '/api/accounts', undefined, cookie)).body).not.toHaveProperty('guardCode');

    // A code that cannot be one never reaches SteamCMD.
    expect((await call('PATCH', '/api/accounts', { steam: { ...account, guardCode: 'a b' } }, cookie)).status).toBe(400);
  });

  it('notes the changes that only the next start applies', async () => {
    const { call, cookie, server, store } = await setUp();
    const { instance, content } = store.load();
    const saveInstance = (changed: object) =>
      call('PUT', '/api/config/instance', { revision: store.load().revisions.instance, instance: changed }, cookie);
    const saveContent = (changed: object) => call('PUT', '/api/config/content', { revision: store.load().revisions.content, content: changed }, cookie);

    await saveInstance({ ...instance, restart: { ...instance.restart, times: ['06:00'] } });
    await saveContent(content);
    await call('PATCH', '/api/accounts', { steamApiKey: GOOD_KEY }, cookie);
    await call('PATCH', '/api/accounts', { adminPassword: 'admin-pass-1' }, cookie);
    expect(server.restartNotes).toBe(0);

    await saveInstance({ ...instance, maxPlayers: 10 });
    await saveContent({ ...content, mission: 'empty.sahrani' });
    await call('PATCH', '/api/accounts', { adminPassword: 'admin-pass-2' }, cookie);
    expect(server.restartNotes).toBe(3);
  });

  it('marks the cookie Secure behind HTTPS, or always with COOKIE_SECURE', async () => {
    const plain = manager();
    expect((await plain.call('POST', '/api/setup', { ...SETUP, code: plain.code })).setCookie).not.toContain('Secure');
    expect((await plain.call('POST', '/api/session', OWNER, { headers: { 'x-forwarded-proto': 'https' } })).setCookie).toContain('; Secure');
    const forced = await setUp('', true);
    expect((await forced.call('POST', '/api/session', OWNER)).setCookie).toContain('; Secure');
  });
});

describe('sessions', () => {
  it('signs in by name, ignoring its case, and refuses a wrong name or password alike', async () => {
    const { call } = await setUp();
    expect(await call('POST', '/api/session', { name: 'boss', password: 'wrong-pass-1' })).toMatchObject({ status: 401, body: { error: 'Wrong name or password' } });
    expect(await call('POST', '/api/session', { name: 'nobody', password: 'owner-pass-1' })).toMatchObject({ status: 401, body: { error: 'Wrong name or password' } });
    const signedIn = await call('POST', '/api/session', { name: 'BOSS', password: 'owner-pass-1' });
    // The answer is the session, as it reads afterwards.
    const { cookie } = signedIn;
    expect(signedIn.body).toEqual((await call('GET', '/api/session', undefined, cookie)).body);
    expect(signedIn.body).toMatchObject({ user: { name: 'boss', role: 'owner' }, setupRequired: false });
    // A cookie with another name in it is not valid.
    expect((await call('GET', '/api/session', undefined, cookie!.replace('.boss.', '.mia.'))).body).toMatchObject({ user: null });
  });

  it('changes the own password and ends the other sessions', async () => {
    const { call, login, cookie } = await setUp();
    const other = await login('boss', 'owner-pass-1');
    expect(await call('PUT', '/api/session/password', { current: 'wrong-pass-1', next: 'new-pass-123' }, cookie)).toMatchObject({ status: 403 });
    expect((await call('PUT', '/api/session/password', { current: 'owner-pass-1', next: 'short' }, cookie)).status).toBe(400);

    const changed = await call('PUT', '/api/session/password', { current: 'owner-pass-1', next: 'new-pass-123' }, cookie);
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
    expect(await call('PUT', '/api/session/password', { current: 'env-pass-123', next: 'new-pass-123' }, cookie)).toMatchObject({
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
    const out = await call('DELETE', '/api/session/all', undefined, cookie);
    expect(out).toMatchObject({ status: 200, body: { ok: true } });
    expect(out.setCookie).toMatch(/^dzm_session=;.*Max-Age=0/);
    expect((await call('GET', '/api/metrics', undefined, cookie)).status).toBe(401);
    expect((await call('GET', '/api/metrics', undefined, other)).status).toBe(401);
    expect((await call('GET', '/api/metrics', undefined, someoneElse)).status).toBe(200);
    expect((await call('DELETE', '/api/session/all')).status).toBe(401);
  });

  it('signs out everywhere the built-in owner too', async () => {
    const { call, login } = manager('env-pass-123');
    const cookie = await login('owner', 'env-pass-123');
    expect((await call('DELETE', '/api/session/all', undefined, cookie)).status).toBe(200);
    expect((await call('GET', '/api/session', undefined, cookie)).body).toMatchObject({ user: null });
    expect(await login('owner', 'env-pass-123')).toMatch(/^dzm_session=/);
  });
});

describe('users', () => {
  it('are managed by owners, and every change ends the sessions of the user it changes', async () => {
    const { call, cookie, login } = await setUp();
    const added = await call('POST', '/api/users', { name: 'Mia', role: 'moderator', password: 'mia-pass-123' }, cookie);
    expect(added.body).toEqual({ name: 'mia', role: 'moderator', builtIn: false, createdAt: expect.any(String), lastLogin: null });
    expect((await call('GET', '/api/users', undefined, cookie)).body).toEqual([
      { name: 'boss', role: 'owner', builtIn: false, createdAt: expect.any(String), lastLogin: null },
      added.body,
    ]);
    expect(JSON.stringify(added.body)).not.toContain('scrypt');
    expect((await call('POST', '/api/users', { name: 'MIA', role: 'admin', password: 'mia-pass-123' }, cookie)).status).toBe(409);
    expect((await call('POST', '/api/users', { name: 'ab', role: 'admin', password: 'ab-pass-1234' }, cookie)).status).toBe(400);
    expect((await call('POST', '/api/users', { name: 'max', role: 'god', password: 'max-pass-123' }, cookie)).status).toBe(400);

    let mia = await login('mia', 'mia-pass-123');
    expect((await call('PATCH', '/api/users/MIA', { role: 'admin' }, cookie)).body).toMatchObject({ name: 'mia', role: 'admin' });
    expect((await call('GET', '/api/metrics', undefined, mia)).status).toBe(401);

    mia = await login('mia', 'mia-pass-123');
    expect((await call('PATCH', '/api/users/mia', { password: 'mia-pass-456' }, cookie)).status).toBe(200);
    expect((await call('GET', '/api/metrics', undefined, mia)).status).toBe(401);
    expect(await login('mia', 'mia-pass-123')).toBeUndefined();

    mia = await login('mia', 'mia-pass-456');
    expect((await call('DELETE', '/api/users/mia', undefined, cookie)).body).toEqual({ ok: true });
    expect((await call('GET', '/api/users', undefined, cookie)).body).toHaveLength(1);
    expect((await call('GET', '/api/metrics', undefined, mia)).status).toBe(401);
    expect((await call('DELETE', '/api/users/mia', undefined, cookie)).status).toBe(404);
  });

  it('never lets an owner demote or remove itself', async () => {
    const { call, cookie } = await setUp();
    expect(await call('PATCH', '/api/users/boss', { role: 'admin' }, cookie)).toMatchObject({ status: 409, body: { error: 'You cannot change your own role' } });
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
    expect((await call('PATCH', '/api/users/owner', { role: 'admin' }, boss)).status).toBe(409);
    expect((await call('PATCH', '/api/users/owner', { password: 'new-pass-123' }, boss)).status).toBe(409);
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
    expect(reachable.sort()).toEqual(['GET /api/health', 'GET /api/session', 'HEAD /api/health', 'HEAD /api/session', 'POST /api/session']);
  });

  it('serves every request the UI client can make', async () => {
    const { app } = manager();
    const routes = registeredRoutes(app.printRoutes({ commonPrefix: false })).map(
      ([method, url]) => [method, new RegExp(`^${url.replaceAll('.', '\\.').replaceAll(/:\w+/g, '[^/]+')}$`)] as const,
    );
    // The client, loaded by its path: its types belong to the UI's build, not to this one.
    const { api } = (await import(path.resolve(import.meta.dirname, '../../ui/src/api.ts'))) as { api: Record<string, unknown> };
    const requests: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      requests.push(`${init?.method ?? 'GET'} ${url}`);
      return Response.json({});
    });
    // One value for every argument: any text, number, object or file the client builds a request from.
    const anything: unknown = new Proxy(() => {}, { get: (_target, key) => (key === Symbol.toPrimitive || key === 'toJSON' ? () => 'x' : anything) });
    try {
      for (const member of Object.values(api)) {
        const result = typeof member === 'function' ? (member as (...args: unknown[]) => unknown)(anything, anything, anything, anything) : member;
        // A request answers with a promise; a URL the UI links to is requested by the browser with GET.
        if (result instanceof Promise) await result;
        else requests.push(`GET ${String(result)}`);
      }
    } finally {
      vi.unstubAllGlobals();
    }

    expect(requests).toHaveLength(Object.keys(api).length);
    const unknown = requests.filter((request) => {
      const [method, url] = request.split(' ') as [string, string];
      return !routes.some(([routeMethod, pattern]) => routeMethod === method && pattern.test(url.split('?')[0]!));
    });
    expect(unknown).toEqual([]);
  });

  it('lets each role do what the role table allows, and nothing more', async () => {
    const { call, cookie, signedIn } = await setUp();
    const admin = await signedIn('ann', 'admin');
    const moderator = await signedIn('mona', 'moderator');
    const as = (who: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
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
      ['PATCH', '/api/accounts'],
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
    expect((await call('GET', '/api/crashes/x.md')).status).toBe(401);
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
    await call('PATCH', '/api/accounts', { steamApiKey: GOOD_KEY, adminPassword: '' }, cookie);
    const hook = await call('POST', '/api/hooks', { name: 'Team', kind: 'discord', url: 'https://hooks.test/api/webhooks/1/token-part', events: [], enabled: true }, cookie);
    const hookId = (hook.body as { id: string }).id;
    await call('PATCH', `/api/hooks/${hookId}`, { name: 'Team', enabled: true }, cookie);
    await call('PATCH', `/api/hooks/${hookId}`, { name: 'Crew' }, cookie);
    await call('DELETE', `/api/hooks/${hookId}`, undefined, cookie);
    await call('POST', '/api/updates/apply', undefined, cookie);
    await call('POST', '/api/users', { name: 'Mia', role: 'moderator', password: 'mia-pass-123' }, cookie);
    await call('PATCH', '/api/users/mia', { role: 'moderator', password: 'mia-pass-456' }, cookie);
    await call('PUT', '/api/files/content', { path: 'profiles/notes.txt', content: 'x', revision: null }, cookie);
    await call('PUT', '/api/players/whitelist', [{ id: STEAM_ID, note: 'Friend' }], cookie);
    await call('PUT', '/api/players/priority', [STEAM_ID], cookie);
    await call('PUT', '/api/players/priority', [STEAM_ID], cookie);
    await call('PUT', '/api/session/password', { current: 'owner-pass-1', next: 'new-pass-123' }, cookie);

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
    const attempts = await Promise.all(Array.from({ length: 15 }, () => call('POST', '/api/session', { name: 'boss', password: 'wrong-pass' }, { from: '10.0.0.1' })));
    expect(attempts.filter((attempt) => attempt.status === 401)).toHaveLength(10);
    expect(attempts.filter((attempt) => attempt.status === 429)).toHaveLength(5);
    expect((await call('POST', '/api/session', OWNER, { from: '10.0.0.1' })).status).toBe(429);
    // Someone else is not locked out.
    expect((await call('POST', '/api/session', OWNER, { from: '10.0.0.2' })).status).toBe(200);
  });

  it('limits each name on its own, so behind one proxy a name under attack does not lock out the others', async () => {
    const { call, signedIn } = await setUp();
    await signedIn('mia', 'admin');
    for (let attempt = 0; attempt < 10; attempt++) await call('POST', '/api/session', { name: 'boss', password: 'wrong-pass' }, { from: '10.0.0.1' });
    expect((await call('POST', '/api/session', OWNER, { from: '10.0.0.1' })).status).toBe(429);
    expect((await call('POST', '/api/session', { name: 'MIA', password: 'mia-pass-123' }, { from: '10.0.0.1' })).status).toBe(200);
  });

  // Each wrong password costs a full password hash, a hundred of them take a few seconds.
  it('has a ceiling for all addresses together, and says so in the log once', { timeout: 30_000 }, async () => {
    const { call, logs } = await setUp();
    for (let client = 0; client < 10; client++) {
      await Promise.all(Array.from({ length: 10 }, () => call('POST', '/api/session', { name: 'boss', password: 'wrong-pass' }, { from: `10.0.1.${client}` })));
    }
    expect((await call('POST', '/api/session', OWNER, { from: '10.0.2.1' })).status).toBe(429);
    expect((await call('POST', '/api/session', OWNER, { from: '10.0.2.2' })).status).toBe(429);
    expect(logs.retained().filter((entry) => entry.text.startsWith('Sign-ins refused for a few minutes'))).toHaveLength(1);
  });
});

describe('HTTP hardening', () => {
  it('refuses state-changing requests from other sites, but not non-browser clients', async () => {
    const { call, cookie } = await setUp();
    const post = (headers: Record<string, string>) => call('DELETE', '/api/session', undefined, { cookie, headers });
    expect((await post({ 'sec-fetch-site': 'same-site' })).status).toBe(403);
    expect((await post({ 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await post({ origin: 'https://evil.example', host: 'manager.example' })).status).toBe(403);
    expect((await post({ origin: 'https://manager.example', host: 'manager.example' })).status).toBe(200);
    expect((await post({ 'sec-fetch-site': 'same-origin' })).status).toBe(200);
    expect((await post({})).status).toBe(200);
    // The login too: a foreign page cannot sign the browser in.
    expect((await call('POST', '/api/session', OWNER, { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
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
    const { call, cookie, logs, eventLog } = await setUp();
    vi.spyOn(eventLog, 'list').mockImplementation(() => {
      throw new TypeError('broken inside');
    });
    const failed = await call('GET', '/api/events', undefined, cookie);
    expect(failed).toMatchObject({ status: 500, body: { error: 'Internal error, see the manager log' } });
    expect(logs.retained().some((entry) => entry.text.startsWith('HTTP error in GET /api/events: TypeError: broken inside'))).toBe(true);
  });

  it('limits request bodies, small where no session is needed', async () => {
    const { call, cookie, store } = await setUp();
    expect((await call('POST', '/api/session', { name: 'boss', password: 'x'.repeat(20_000) })).status).toBe(413);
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
    expect((await refusing.call('PATCH', `/api/hooks/${created.body.id}`, { url: 'http://127.0.0.1/' }, cookie!)).status).toBe(400);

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
    expect((await call('PATCH', `/api/hooks/${id}`, { name: 'Renamed', enabled: false }, cookie)).body).toEqual({ ...view, name: 'Renamed', enabled: false });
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
    expect(saved).toMatchObject({ status: 200, body: { revision: expect.any(String) } });
    expect(fs.readFileSync(file, 'utf8')).toBe('mine');
  });

  it('deletes a config file once, and nothing outside the config files', async () => {
    const { call, cookie, dir, server, events } = await setUp();
    await call('PUT', '/api/files/content', { path: 'profiles/Mod/notes.txt', content: 'v1', revision: null }, cookie);
    events.length = 0;
    server.restartNotes = 0;

    expect((await call('DELETE', '/api/files?path=profiles/Mod/notes.txt', undefined, cookie)).status).toBe(200);
    // The folder it leaves empty goes with it.
    expect(fs.existsSync(path.join(dir, 'server/profiles/Mod'))).toBe(false);
    expect(await call('DELETE', '/api/files?path=profiles/Mod/notes.txt', undefined, cookie)).toMatchObject({ status: 404, body: { error: 'File not found' } });
    expect((await call('DELETE', '/api/files', undefined, cookie)).status).toBe(400);
    expect((await call('DELETE', '/api/files?path=profiles/../../secrets.json', undefined, cookie)).status).toBeGreaterThanOrEqual(400);
    expect(fs.existsSync(path.join(dir, 'secrets.json'))).toBe(true);
    expect(events).toEqual(['changed: File deleted: profiles/Mod/notes.txt (by boss)']);
    expect(server.restartNotes).toBe(1);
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
    expect(report.headers['content-disposition']).toBe(`attachment; filename="${name}"`);
    const text = String(report.body);
    for (const part of ['- Uptime: 1 h 0 min', '- Exit: signal SIGSEGV', '- Game build: 100', '- Mission: dayzOffline.chernarusplus', 'CF (@cf, 1559212036)', 'line 100\n', 'line 399', 'Access violation', '- DayZServer_x64.mdmp']) {
      expect(text).toContain(part);
    }
    expect(text).not.toContain('line 99\n');
    expect(text).not.toContain('an earlier run');
    expect(text).toContain('````text\nAccess violation ```\n````');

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
  const TYPES = typesXml('Rifle');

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
      mods: [{ id: '1', title: 'Guns', folder: 'mods/guns', files: [], shipped: [{ path: 'Extras/types.xml', type: 'types', replaced: false }] }],
      misc: { folder: 'misc', files: [] },
      unsorted: [{ folder: 'extra', files: [expect.objectContaining({ name: 'Cars.xml', entries: 1 })] }],
      vanilla: { references: [], missing: [] },
    });

    // Every change answers with the economy as it is now.
    const shipped = await call('POST', '/api/economy/files', { modId: '1', path: 'Extras/types.xml' }, cookie);
    expect(shipped.body.mods[0]).toMatchObject({ files: [expect.objectContaining({ name: 'types.xml', type: 'types' })], shipped: [] });
    expect((await call('POST', '/api/economy/files', { modId: '1', path: 'Extras/types.xml' }, cookie)).status).toBe(409);
    expect((await call('POST', '/api/economy/files', { modId: null, path: 'Extras/types.xml' }, cookie)).status).toBe(400);
    expect((await call('POST', '/api/economy/files', { modId: '1', name: 'types.xml', content: TYPES }, cookie)).status).toBe(409);
    const added = await call('POST', '/api/economy/files', { modId: null, name: 'Cars.xml', content: TYPES }, cookie);
    expect(added.body.misc).toEqual({ folder: 'misc', files: [expect.objectContaining({ name: 'Cars.xml', type: 'types' })] });
    expect((await call('POST', '/api/economy/files', { folder: 'extra', name: 'Boats.xml', content: TYPES }, cookie)).status).toBe(400);
    expect((await call('POST', '/api/economy/folders/move', { from: 'extra', modId: null }, cookie)).status).toBe(409);
    expect((await call('DELETE', '/api/economy/files?folder=misc&name=Cars.xml', undefined, cookie)).body).toEqual({ ok: true });
    expect((await call('POST', '/api/economy/folders/move', { from: 'extra', modId: null }, cookie)).body).toMatchObject({ unsorted: [], misc: { files: [expect.objectContaining({ name: 'Cars.xml' })] } });
    const moved = await call('POST', '/api/economy/folders/move', { from: 'misc', modId: '1' }, cookie);
    expect(moved.body.mods[0].files.map((file: { name: string }) => file.name)).toEqual(['types.xml', 'Cars.xml']);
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

// --- What stops and starts the game: the real controller and coordinator on an in-memory runner ---

const BUSY = { status: 409, body: { error: 'Another operation is in progress' } };

describe('server actions', () => {
  it('starts, restarts and stops the game for whoever asks, each as one operation that shows in the status', async () => {
    const { call, cookie, runner, events, run, status, idle, holdUpdates, signedIn, backupList } = await liveSetUp();
    expect((await call('POST', '/api/server/explode', undefined, cookie)).status).toBe(400);
    expect(await status()).toMatchObject({ state: 'stopped', busy: false, installed: true, runnerConnected: true });

    const release = holdUpdates();
    expect((await call('POST', '/api/server/start', undefined, cookie)).status).toBe(202);
    expect(await status()).toMatchObject({ state: 'updating', busy: true, operation: 'Updating game' });
    expect(await call('POST', '/api/server/stop', undefined, cookie)).toMatchObject(BUSY);
    release();
    expect(await idle()).toMatchObject({ state: 'starting', startedAt: expect.any(String), lastError: null });
    expect(runner.game).toBeDefined();

    const admin = await signedIn('ann', 'admin');
    expect(await run('/api/server/restart', undefined, admin)).toMatchObject({ state: 'starting' });
    expect(runner.signals).toEqual(['SIGTERM']);
    expect(runner.starts).toHaveLength(2);
    // A restart by hand takes no backup, whatever the settings say about planned restarts.
    expect(await backupList()).toEqual([]);

    expect(await run('/api/server/stop')).toMatchObject({ state: 'stopped', startedAt: null });
    expect(runner.game).toBeUndefined();
    expect(events).toEqual(['started: Server started (by boss)', 'restarted: Restarted: manual restart (by ann)', 'stopped: Server stopped (by boss)']);
    // The history a browser reads says the same, newest first.
    expect((await call('GET', '/api/events?limit=2', undefined, cookie)).body).toEqual([
      { at: expect.any(String), type: 'stopped', text: 'Server stopped', by: 'boss' },
      { at: expect.any(String), type: 'restarted', text: 'Restarted: manual restart', by: 'ann' },
    ]);
  });

  it('plans and cancels a restart by hand, only for a game that runs; an operation by hand drops the plan', async () => {
    const { call, cookie, events, run, status, start } = await liveSetUp();
    expect(await call('POST', '/api/restart/plan', { minutes: 5 }, cookie)).toMatchObject({ status: 409, body: { error: 'The server is not running' } });
    await start();
    expect((await call('POST', '/api/restart/plan', { minutes: 0 }, cookie)).status).toBe(400);

    expect(await call('POST', '/api/restart/plan', { minutes: 5 }, cookie)).toMatchObject({ status: 200, body: { ok: true } });
    expect((await status()).restart).toEqual({ at: expect.any(String), reasons: [{ kind: 'manual' }] });
    expect((await call('DELETE', '/api/restart/plan', undefined, cookie)).status).toBe(200);
    expect((await status()).restart).toBeNull();
    expect(await call('DELETE', '/api/restart/plan', undefined, cookie)).toMatchObject({ status: 409, body: { error: 'No restart is planned' } });

    await call('POST', '/api/restart/plan', { minutes: 5 }, cookie);
    expect((await run('/api/server/restart')).restart).toBeNull();
    expect(events).toEqual(
      ['changed: Restart planned in 5 minutes', 'changed: Planned restart cancelled', 'changed: Restart planned in 5 minutes', 'restarted: Restarted: manual restart'].map(
        (event) => `${event} (by boss)`,
      ),
    );
  });

  it('leaves a planned restart as it was when a request by hand is refused by its route, whatever refuses it; only one that begins drops the plan', async () => {
    const { call, cookie, dir, serverDir, store, runner, events, run, start, status, backupList } = await liveSetUp();
    await start();
    // What the refusals need: a backup without the access lists, a file that is no backup, a config package.
    fs.rmSync(path.join(serverDir, 'ban.txt'));
    await run('/api/backups');
    const [backup] = await backupList();
    expect(backup!.manifest!.parts).toEqual(['world', 'profiles']);
    const invalid = '2020-01-01_00-00-00_manual.tar.gz';
    fs.writeFileSync(path.join(dir, 'backups', invalid), 'not an archive');
    const { name: exported } = (await call('POST', '/api/packages', { label: 'export' }, cookie)).body as ConfigPackage;

    await call('POST', '/api/restart/plan', { minutes: 5 }, cookie);
    const { restart: plan } = await status();
    expect(plan).toMatchObject({ reasons: [{ kind: 'manual' }] });
    events.length = 0;
    const refused = async (url: string, payload: object | undefined, status: number, error?: string) => {
      const answer = await call('POST', url, payload, cookie);
      expect(answer, url).toMatchObject({ status, body: { error: error === undefined ? expect.any(String) : expect.stringContaining(error) } });
    };
    const restore = `/api/backups/${backup!.name}/restore`;
    const importStaged = '/api/packages/staged/import';

    await refused('/api/server/explode', undefined, 400);
    await refused('/api/world/wipe', { scope: 'everything' }, 400);
    await refused('/api/backups/2019-01-01_00-00-00_manual.tar.gz/restore', { parts: ['world'] }, 404, 'Backup not found');
    await refused(`/api/backups/${invalid}/restore`, { parts: ['world'] }, 400, 'This backup is invalid');
    await refused(restore, undefined, 400);
    await refused(restore, { parts: [] }, 400);
    await refused(restore, { parts: ['access'] }, 400, 'The backup does not contain: access');
    const { content } = store.load();
    store.saveContent({ ...content, mission: 'dayzOffline.enoch' });
    await refused(restore, { parts: ['world'] }, 409, 'The world is from the map chernarusplus');
    store.saveContent(content);
    await refused(importStaged, { profiles: [], keepWorld: false }, 409, 'No package is staged');
    expect((await call('POST', `/api/packages/${exported}/stage`, undefined, cookie)).status).toBe(200);
    await refused(importStaged, undefined, 400);
    await refused(importStaged, { profiles: ['profiles/Mod/other.json'], keepWorld: false }, 400, 'not a profiles/ file of this package');

    // Nothing of all that touched the plan, the game or the history.
    expect((await status()).restart).toEqual(plan);
    expect(runner.signals).toEqual(['SIGTERM']);
    expect(events).toEqual([]);

    // The import that begins drops it.
    expect((await run(importStaged, { profiles: [], keepWorld: false })).restart).toBeNull();
    expect(events).toEqual(['imported: Config package "export" from Test Server imported (by boss)']);
  });
});

describe('world backups', () => {
  it('takes a manual backup around a stop of the running game, and lists, downloads and deletes it', async () => {
    const { call, cookie, dir, runner, events, run, start, backupList } = await liveSetUp();
    await start();
    expect(await run('/api/backups')).toMatchObject({ state: 'starting', lastError: null });
    expect(runner.signals).toEqual(['SIGTERM']);
    expect(runner.starts).toHaveLength(2);

    const [backup, ...others] = await backupList();
    expect(others).toEqual([]);
    expect(backup!.manifest).toMatchObject({ reason: 'manual', cleanStop: true, instance: 'Test Server', parts: ['world', 'profiles', 'access'] });
    const { name } = backup!;
    expect(events).toEqual([`backup: Backup created: ${name} (by boss)`]);

    const file = path.join(dir, 'backups', name);
    const downloaded = await call('GET', `/api/backups/${name}/download`, undefined, cookie);
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers).toMatchObject({ 'content-type': 'application/gzip', 'content-disposition': `attachment; filename="${name}"` });
    expect(downloaded.raw.equals(fs.readFileSync(file))).toBe(true);
    expect(await entriesOf(file)).toEqual(expect.arrayContaining(['world/storage_1/players.db', 'profiles/Mod/config.json', 'access/ban.txt']));

    // A stopped game stays stopped.
    await run('/api/server/stop');
    expect(await run('/api/backups')).toMatchObject({ state: 'stopped', lastError: null });
    expect(runner.starts).toHaveLength(2);
    expect(await backupList()).toHaveLength(2);

    events.length = 0;
    expect((await call('DELETE', `/api/backups/${name}`, undefined, cookie)).status).toBe(200);
    expect(fs.existsSync(file)).toBe(false);
    expect(events).toEqual([`changed: Backup deleted: ${name} (by boss)`]);
    expect((await call('DELETE', `/api/backups/${name}`, undefined, cookie)).status).toBe(404);
    expect((await call('GET', `/api/backups/${name}/download`, undefined, cookie)).status).toBe(404);
    // Only archives of the backup folder, whatever the name says.
    expect((await call('DELETE', '/api/backups/..%2Fsecrets.json', undefined, cookie)).status).toBe(404);
    expect(fs.existsSync(path.join(dir, 'secrets.json'))).toBe(true);
    expect(events).toHaveLength(1);
  });

  it('takes the backup of a planned restart while the game is stopped for it; a backup that fails is recorded and the restart goes on', async () => {
    const { call, cookie, dir, store, runner, events, start, status, planDue, backupList } = await liveSetUp();
    await start();
    /** Plans a restart by hand and lets the coordinator carry it out. */
    const restartAsPlanned = async () => {
      expect((await call('POST', '/api/restart/plan', { minutes: 1 }, cookie)).status).toBe(200);
      events.length = 0;
      await planDue(1);
      expect(await status()).toMatchObject({ state: 'starting', busy: false, restart: null, lastError: null });
    };

    await restartAsPlanned();
    const [backup, ...others] = await backupList();
    expect(others).toEqual([]);
    expect(backup!.manifest).toMatchObject({ reason: 'restart', cleanStop: true, parts: ['world', 'profiles', 'access'] });
    // The coordinator carries the plan out: neither event names the user who planned it.
    expect(events).toEqual([`backup: Backup created: ${backup!.name}`, 'restarted: Restarted: manual restart']);
    expect(runner.signals).toEqual(['SIGTERM']);
    expect(runner.starts).toHaveLength(2);

    // A file where the backups go: no archive can be written.
    fs.rmSync(path.join(dir, 'backups'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'backups'), 'in the way');
    await restartAsPlanned();
    expect(events).toEqual([expect.stringMatching(/^backup-failed: Backup before the restart failed: .+$/), 'restarted: Restarted: manual restart']);
    expect(runner.starts).toHaveLength(3);
    expect(runner.game).toBeDefined();

    // Without "Back up on every planned restart", none is tried.
    const { instance } = store.load();
    store.saveInstance({ ...instance, backup: { ...instance.backup, onRestart: false } });
    await restartAsPlanned();
    expect(events).toEqual(['restarted: Restarted: manual restart']);
    expect(runner.starts).toHaveLength(4);
  });

  it('refuses every operation while another one runs, and none of them leaves a trace', async () => {
    const { call, cookie, runner, events, start, idle, status, holdUpdates, backupList, packageList, text, world } = await liveSetUp();
    await start();
    const created = (await call('POST', '/api/packages', { label: 'export' }, cookie)).body as ConfigPackage;
    expect((await call('POST', `/api/packages/${created.name}/stage`, undefined, cookie)).status).toBe(200);
    events.length = 0;

    // The backup is taken, and the start after it waits for Steam.
    const release = holdUpdates();
    expect((await call('POST', '/api/backups', undefined, cookie)).status).toBe(202);
    const [backup] = await vi.waitFor(
      async () => {
        const list = await backupList();
        expect(list).toHaveLength(1);
        return list;
      },
      { timeout: 20_000 },
    );
    await vi.waitFor(async () => expect(await status()).toMatchObject({ busy: true, state: 'updating' }));

    for (const [url, payload] of [
      ['/api/server/start'],
      ['/api/server/stop'],
      ['/api/server/restart'],
      ['/api/backups'],
      [`/api/backups/${backup!.name}/restore`, { parts: ['world'] }],
      ['/api/world/wipe', { scope: 'all' }],
      ['/api/packages/staged/import', { profiles: [], keepWorld: false }],
    ] as const) {
      expect(await call('POST', url, payload, cookie), url).toMatchObject(BUSY);
    }
    release();
    expect(await idle()).toMatchObject({ state: 'starting', lastError: null });

    expect(runner.signals).toEqual(['SIGTERM']);
    expect(runner.starts).toHaveLength(2);
    expect(events).toEqual([`backup: Backup created: ${backup!.name} (by boss)`]);
    expect(await backupList()).toHaveLength(1);
    expect(await packageList()).toHaveLength(1);
    expect(text(`${world}/players.db`)).toBe('players v1');
    // The refused import did not take hold of the staged package.
    expect((await call('GET', '/api/packages/staged', undefined, cookie)).body).toMatchObject({ preview: { manifest: { label: 'export' } } });
    expect((await call('DELETE', '/api/packages/staged', undefined, cookie)).status).toBe(200);
  });

  it('reports a backup or a wipe that fails before anything changed, as an event and in the status, and starts the game again', async () => {
    const { dir, serverDir, runner, events, run, start, backupList, text, world, mission, signedIn } = await liveSetUp();
    await start();
    const content = ['mpmissions', 'profiles', 'ban.txt'];
    const kept = path.join(dir, 'kept');
    fs.mkdirSync(kept);
    for (const entry of content) fs.renameSync(path.join(serverDir, entry), path.join(kept, entry));
    // Nothing to back up is an answer to whoever asked, not a failed backup.
    expect(await run('/api/backups')).toMatchObject({ state: 'starting', lastError: 'Nothing to back up yet' });
    expect(events).toEqual([]);
    expect(await backupList()).toEqual([]);

    for (const entry of content) fs.renameSync(path.join(kept, entry), path.join(serverDir, entry));
    // A file where the backups go: no archive can be written.
    fs.rmSync(path.join(dir, 'backups'), { recursive: true, force: true });
    fs.writeFileSync(path.join(dir, 'backups'), 'in the way');
    expect(await run('/api/backups')).toMatchObject({ state: 'starting', lastError: expect.any(String) });
    expect(events).toEqual([expect.stringMatching(/^backup-failed: Backup failed: .+ \(by boss\)$/)]);

    // Without its safety backup, a wipe deletes nothing.
    const admin = await signedIn('ann', 'admin');
    expect(await run('/api/world/wipe', { scope: 'all' }, admin)).toMatchObject({ state: 'starting', lastError: expect.any(String) });
    expect(events.slice(1)).toEqual([expect.stringMatching(/^operation-failed: Wipe failed: .+ \(by ann\)$/)]);
    expect(text(`${world}/players.db`)).toBe('players v1');
    expect(text(`${mission}/init.c`)).toBe('init v1');
    // Stopped three times, and running again each time.
    expect(runner.signals).toEqual(['SIGTERM', 'SIGTERM', 'SIGTERM']);
    expect(runner.starts).toHaveLength(4);
    expect(runner.game).toBeDefined();
  });

  it('restores the chosen parts of a backup after saving the current state, and refuses a restore that cannot work before it stops the game', async () => {
    const { call, cookie, store, runner, events, run, start, backupList, put, text, world } = await liveSetUp();
    await start();
    await run('/api/backups');
    const { name } = (await backupList())[0]!;
    put(`${world}/players.db`, 'players v2');
    put('profiles/Mod/config.json', 'mod v2');
    put('ban.txt', 'bans v2');
    events.length = 0;

    const restore = (backup: string, body?: object) => call('POST', `/api/backups/${backup}/restore`, body, cookie);
    expect(await restore('2020-01-01_00-00-00.tar.gz', { parts: ['world'] })).toMatchObject({ status: 404, body: { error: 'Backup not found' } });
    expect((await restore(name)).status).toBe(400);
    expect((await restore(name, { parts: [] })).status).toBe(400);
    expect((await restore(name, { parts: ['mission'] })).status).toBe(400);
    const { content } = store.load();
    store.saveContent({ ...content, mission: 'dayzOffline.enoch' });
    expect(await restore(name, { parts: ['world'] })).toMatchObject({ status: 409, body: { error: expect.stringContaining('The world is from the map chernarusplus') } });
    store.saveContent(content);
    // Only the backup at the beginning stopped the game.
    expect(runner.signals).toEqual(['SIGTERM']);
    expect(events).toEqual([]);

    // One part: the others stay as they are.
    expect(await run(`/api/backups/${name}/restore`, { parts: ['world'] })).toMatchObject({ state: 'starting', lastError: null });
    expect(text(`${world}/players.db`)).toBe('players v1');
    expect(text('profiles/Mod/config.json')).toBe('mod v2');
    expect(text('ban.txt')).toBe('bans v2');
    const [safety, manual, ...others] = await backupList();
    expect(others).toEqual([]);
    expect([safety!.manifest!.reason, manual!.name]).toEqual(['before-restore', name]);
    expect(events).toEqual([`restored: Backup restored: ${name} (world). The previous state is saved as ${safety!.name}. (by boss)`]);

    // The whole backup.
    await run(`/api/backups/${name}/restore`, { parts: ['world', 'profiles', 'access'] });
    expect(text('profiles/Mod/config.json')).toBe('mod v1');
    expect(text('ban.txt')).toBe('bans v1');
    expect((await backupList()).map((backup) => backup.manifest!.reason).sort()).toEqual(['before-restore', 'before-restore', 'manual']);
    expect(runner.starts).toHaveLength(4);
    expect(runner.game).toBeDefined();
  });

  it('starts the game again after a restore that failed before it changed anything, and leaves it stopped after one that failed halfway', async () => {
    const { cookie, call, dir, serverDir, runner, events, run, start, backupList, put, text, world } = await liveSetUp();
    put('battleye/bans.txt', 'be bans v1');
    put(`${world}/data/big.bin`, randomBytes(400_000));
    await start();
    await run('/api/backups');
    await run('/api/backups');
    const [damaged, whole] = (await backupList()).map((backup) => backup.name);
    put(`${world}/players.db`, 'players v2');
    events.length = 0;

    // Damaged after the manifest: the check passes, unpacking fails.
    const file = path.join(dir, 'backups', damaged!);
    fs.truncateSync(file, Math.floor(fs.statSync(file).size * 0.6));
    const early = await run(`/api/backups/${damaged}/restore`, { parts: ['world'] });
    expect(early).toMatchObject({ state: 'starting', lastError: expect.stringMatching(/^Restore failed: .+ The previous state is saved as .+before-restore/) });
    expect(events).toEqual([`operation-failed: ${early.lastError} (by boss)`]);
    expect(text(`${world}/players.db`)).toBe('players v2');
    expect(runner.game).toBeDefined();

    // battleye/ is now a file: the last access list cannot be put in place.
    fs.rmSync(path.join(serverDir, 'battleye'), { recursive: true });
    put('battleye', 'in the way');
    const starts = runner.starts.length;
    const halfway = await run(`/api/backups/${whole}/restore`, { parts: ['world', 'access'] });
    expect(halfway).toMatchObject({ state: 'stopped', startedAt: null, lastError: expect.stringMatching(/^Restore failed: /) });
    expect(events.slice(1)).toEqual([`operation-failed: ${halfway.lastError} (by boss)`]);
    // Everything is put back, and nobody starts a game on a server folder in that state.
    expect(text(`${world}/players.db`)).toBe('players v2');
    expect(runner.starts).toHaveLength(starts);
    expect(runner.game).toBeUndefined();
    expect((await call('GET', '/api/status', undefined, cookie)).body).toMatchObject({ busy: false, operation: null });
  });

  it('wipes what was asked for after a safety backup, and starts the game again', async () => {
    const { call, runner, events, run, start, backupList, exists, text, world, mission, signedIn } = await liveSetUp();
    await start();
    const admin = await signedIn('ann', 'admin');
    expect((await call('POST', '/api/world/wipe', { scope: 'everything' }, admin)).status).toBe(400);
    expect((await call('POST', '/api/world/wipe', undefined, admin)).status).toBe(400);
    expect(runner.signals).toEqual([]);

    expect(await run('/api/world/wipe', { scope: 'players' }, admin)).toMatchObject({ state: 'starting', lastError: null });
    expect(exists(`${world}/players.db`)).toBe(false);
    expect(text(`${world}/data/events.bin`)).toBe('world v1');
    const [safety, ...others] = await backupList();
    expect(others).toEqual([]);
    expect(safety!.manifest).toMatchObject({ reason: 'before-wipe', parts: ['world', 'profiles', 'access'] });
    expect(events).toEqual([`wiped: Wiped: players, world kept. The previous state is saved as ${safety!.name}. (by ann)`]);

    await run('/api/world/wipe', { scope: 'all' }, admin);
    expect(exists(world)).toBe(false);
    expect(text(`${mission}/init.c`)).toBe('init v1');
    expect(text('profiles/Mod/config.json')).toBe('mod v1');
    expect(runner.signals).toEqual(['SIGTERM', 'SIGTERM']);
    expect(runner.starts).toHaveLength(3);
  });

  it('takes an uploaded backup over while the game runs, and refuses what is not a backup', async () => {
    const { call, cookie, runner, events, run, start, backupList } = await liveSetUp();
    await start();
    await run('/api/backups');
    const { name } = (await backupList())[0]!;
    const archive = (await call('GET', `/api/backups/${name}/download`, undefined, cookie)).raw;
    await call('DELETE', `/api/backups/${name}`, undefined, cookie);
    events.length = 0;

    expect(await call('POST', '/api/backups/upload', { not: 'an archive' }, cookie)).toMatchObject({ status: 400, body: { error: 'Expected a .tar.gz file' } });
    expect(await call('POST', '/api/backups/upload', Buffer.from('not gzip'), cookie)).toMatchObject({
      status: 400,
      body: { error: expect.stringMatching(/^Not a valid backup: /) },
    });
    expect(await backupList()).toEqual([]);

    const uploaded = await call('POST', '/api/backups/upload', archive, cookie);
    expect(uploaded).toMatchObject({ status: 200, body: { name: expect.stringMatching(/_upload\.tar\.gz$/), manifest: { reason: 'upload', instance: 'Test Server' } } });
    expect(await backupList()).toEqual([uploaded.body]);
    expect(events).toEqual([`changed: Backup uploaded: ${uploaded.body.name} (by boss)`]);
    // Only the backup at the beginning stopped the game.
    expect(runner.signals).toEqual(['SIGTERM']);
  });

  it('keeps moderators out of every backup, wipe and config package route', async () => {
    const { call, runner, events, start, signedIn, backupList, packageList } = await liveSetUp();
    await start();
    const moderator = await signedIn('mona', 'moderator');
    // A body the route would accept, so only the role stands in the way.
    const body = { scope: 'all', parts: ['world'], profiles: [], keepWorld: false };
    for (const [method, url] of [
      ['GET', '/api/backups'],
      ['POST', '/api/backups'],
      ['POST', '/api/backups/upload'],
      ['GET', '/api/backups/x.tar.gz/download'],
      ['POST', '/api/backups/x.tar.gz/restore'],
      ['DELETE', '/api/backups/x.tar.gz'],
      ['POST', '/api/world/wipe'],
      ['GET', '/api/packages'],
      ['POST', '/api/packages'],
      ['GET', '/api/packages/x.tar.gz/download'],
      ['DELETE', '/api/packages/x.tar.gz'],
      ['GET', '/api/packages/staged'],
      ['POST', '/api/packages/staged'],
      ['POST', '/api/packages/x.tar.gz/stage'],
      ['GET', '/api/packages/staged/compare'],
      ['POST', '/api/packages/staged/import'],
      ['DELETE', '/api/packages/staged'],
    ] as const) {
      expect(await call(method, url, method === 'POST' ? body : undefined, moderator), `${method} ${url}`).toMatchObject({
        status: 403,
        body: { error: 'Your role does not allow this' },
      });
    }
    expect(runner.signals).toEqual([]);
    expect(events).toEqual([]);
    expect(await backupList()).toEqual([]);
    expect(await packageList()).toEqual([]);
  });
});

describe('config packages', () => {
  it('creates, lists, downloads and deletes packages without touching the game', async () => {
    const { call, cookie, dir, runner, events, start, packageList } = await liveSetUp();
    await start();
    expect((await call('POST', '/api/packages', { label: 'x'.repeat(41) }, cookie)).status).toBe(400);
    const created = await call('POST', '/api/packages', { label: 'Export' }, cookie);
    expect(created).toMatchObject({
      status: 200,
      body: { name: expect.stringMatching(/_export\.tar\.gz$/), manifest: { label: 'Export', automatic: false, managerVersion: '1.2.3', instance: 'Test Server' } },
    });
    const { name } = created.body as ConfigPackage;
    const unnamed = (await call('POST', '/api/packages', undefined, cookie)).body as ConfigPackage;
    expect(unnamed.manifest).toMatchObject({ label: '', automatic: false });
    expect((await packageList()).map((item) => item.name).sort()).toEqual([name, unnamed.name].sort());

    const file = path.join(dir, 'packages', name);
    const downloaded = await call('GET', `/api/packages/${name}/download`, undefined, cookie);
    expect(downloaded.headers).toMatchObject({ 'content-type': 'application/gzip', 'content-disposition': `attachment; filename="${name}"` });
    expect(downloaded.raw.equals(fs.readFileSync(file))).toBe(true);
    expect((await entriesOf(file)).slice(0, 2)).toEqual(['manifest.json', 'content.yaml']);

    expect((await call('DELETE', `/api/packages/${name}`, undefined, cookie)).status).toBe(200);
    expect(fs.existsSync(file)).toBe(false);
    expect((await call('DELETE', `/api/packages/${name}`, undefined, cookie)).status).toBe(404);
    expect((await call('GET', `/api/packages/${name}/download`, undefined, cookie)).status).toBe(404);
    expect(events).toEqual(
      [`Config package created: ${name}`, `Config package created: ${unnamed.name}`, `Config package deleted: ${name}`].map((text) => `changed: ${text} (by boss)`),
    );
    expect(runner.signals).toEqual([]);
  });

  it('stages a package from the history or an upload, shows what it would change, and discards it', async () => {
    const { call, cookie, events, put, text, mission } = await liveSetUp();
    const staged = async () => (await call('GET', '/api/packages/staged', undefined, cookie)).body as { preview: unknown };
    const compare = () => call('GET', `/api/packages/staged/compare?path=${mission}/init.c`, undefined, cookie);
    const { name } = (await call('POST', '/api/packages', { label: 'export' }, cookie)).body as ConfigPackage;
    put(`${mission}/init.c`, 'init v2');
    put(`${mission}/new.xml`, 'only here');
    events.length = 0;

    expect(await staged()).toEqual({ preview: null });
    expect(await compare()).toMatchObject({ status: 409, body: { error: 'No package is staged' } });
    expect((await call('POST', '/api/packages/2020-01-01_00-00-00.tar.gz/stage', undefined, cookie)).status).toBe(404);

    const fromHistory = await call('POST', `/api/packages/${name}/stage`, undefined, cookie);
    expect(fromHistory).toMatchObject({
      status: 200,
      body: { preview: { manifest: { label: 'export' }, mission: null, files: { added: [], changed: [`${mission}/init.c`], removed: [`${mission}/new.xml`] } } },
    });
    expect(await staged()).toEqual(fromHistory.body);
    expect((await compare()).body).toEqual({ current: 'init v2', package: 'init v1' });
    expect((await call('GET', '/api/packages/staged/compare', undefined, cookie)).status).toBe(400);
    expect((await call('DELETE', '/api/packages/staged', undefined, cookie)).status).toBe(200);
    expect(await staged()).toEqual({ preview: null });

    const archive = (await call('GET', `/api/packages/${name}/download`, undefined, cookie)).raw;
    expect((await call('POST', '/api/packages/staged', archive, cookie)).body).toEqual(fromHistory.body);
    // A body that is no archive is refused before it replaces anything; an archive that is no package leaves nothing staged.
    expect(await call('POST', '/api/packages/staged', { not: 'an archive' }, cookie)).toMatchObject({ status: 400, body: { error: 'Expected a .tar.gz file' } });
    expect(await staged()).toEqual(fromHistory.body);
    expect(await call('POST', '/api/packages/staged', Buffer.from('not gzip'), cookie)).toMatchObject({
      status: 400,
      body: { error: expect.stringMatching(/^Not a valid config package: /) },
    });
    expect(await staged()).toEqual({ preview: null });

    // Looking changes nothing.
    expect(text(`${mission}/init.c`)).toBe('init v2');
    expect(events).toEqual([]);
  });

  it('imports the staged package around a stop of the running game, after saving the current configuration', async () => {
    const { call, cookie, runner, events, run, start, packageList, put, text, exists, mission, world } = await liveSetUp();
    await start();
    const { name } = (await call('POST', '/api/packages', { label: 'export' }, cookie)).body as ConfigPackage;
    put(`${mission}/init.c`, 'init v2');
    put(`${mission}/new.xml`, 'only here');
    put('profiles/Mod/config.json', 'mod v2');
    put('profiles/Mod/other.json', 'only here');
    const importStaged = (body?: object) => call('POST', '/api/packages/staged/import', body, cookie);
    events.length = 0;

    expect(await importStaged({ profiles: [], keepWorld: false })).toMatchObject({ status: 409, body: { error: 'No package is staged' } });
    await call('POST', `/api/packages/${name}/stage`, undefined, cookie);
    expect((await importStaged()).status).toBe(400);
    expect((await importStaged({ profiles: [] })).status).toBe(400);
    expect(await importStaged({ profiles: ['profiles/Mod/other.json'], keepWorld: false })).toMatchObject({
      status: 400,
      body: { error: 'profiles/Mod/other.json: not a profiles/ file of this package' },
    });
    expect(runner.signals).toEqual([]);
    // A refused import keeps the package staged and open to the next request.
    expect((await call('GET', '/api/packages/staged', undefined, cookie)).body).toMatchObject({ preview: { profiles: { changed: ['profiles/Mod/config.json'] } } });

    expect(await run('/api/packages/staged/import', { profiles: ['profiles/Mod/config.json'], keepWorld: false })).toMatchObject({ state: 'starting', lastError: null });
    expect(runner.signals).toEqual(['SIGTERM']);
    expect(runner.starts).toHaveLength(2);
    expect(text(`${mission}/init.c`)).toBe('init v1');
    expect(exists(`${mission}/new.xml`)).toBe(false);
    expect(text('profiles/Mod/config.json')).toBe('mod v1');
    expect(text('profiles/Mod/other.json')).toBe('only here');
    expect(text(`${world}/players.db`)).toBe('players v1');
    expect((await packageList()).map((item) => `${item.manifest!.label} ${item.manifest!.automatic}`).sort()).toEqual(['before-import true', 'export false']);
    expect(events).toEqual(['imported: Config package "export" from Test Server imported (by boss)']);
    expect((await call('GET', '/api/packages/staged', undefined, cookie)).body).toEqual({ preview: null });
    expect(await importStaged({ profiles: [], keepWorld: false })).toMatchObject({ status: 409 });
  });

  it('imports over a content.yaml that is broken on disk, and over whatever a config page has open', async () => {
    const { call, cookie, dir, events, run, packageList } = await liveSetUp();
    const config = () => call('GET', '/api/config', undefined, cookie);
    const exported = (await config()).body as ConfigState;
    const { name } = (await call('POST', '/api/packages', { label: 'export' }, cookie)).body as ConfigPackage;
    // The content moves on, and a config page loads it.
    const changed = { ...exported.content, settings: { ...exported.content.settings, disableVoN: 1 } };
    const open = (await call('PUT', '/api/config/content', { revision: exported.revisions.content, content: changed }, cookie)).body as ConfigState;
    fs.writeFileSync(path.join(dir, 'content/content.yaml'), 'mission: [broken');
    expect((await config()).status).toBe(422);
    events.length = 0;

    // The preview compares with what the manager runs with: the last valid version.
    const staged = await call('POST', `/api/packages/${name}/stage`, undefined, cookie);
    expect(staged).toMatchObject({ status: 200, body: { preview: { mission: null, settings: [{ key: 'disableVoN', from: 1, to: exported.content.settings.disableVoN }] } } });
    expect((await call('GET', '/api/packages/staged', undefined, cookie)).body).toEqual(staged.body);

    expect(await run('/api/packages/staged/import', { profiles: [], keepWorld: false })).toMatchObject({ state: 'stopped', lastError: null });
    expect(events).toEqual(['imported: Config package "export" from Test Server imported (by boss)']);
    // The file is whole again and holds the package's content; the page that was open saves over nothing.
    const repaired = await config();
    expect(repaired).toMatchObject({ status: 200, body: { content: exported.content } });
    expect(await call('PUT', '/api/config/content', { revision: open.revisions.content, content: changed }, cookie)).toMatchObject({ status: 409, body: { stale: true } });
    expect((await config()).body).toEqual(repaired.body);
    // What the import saved first is the version the manager ran with, a package that can be imported again.
    const before = (await packageList()).find((item) => item.manifest!.automatic)!;
    expect((await call('POST', `/api/packages/${before.name}/stage`, undefined, cookie)).body).toMatchObject({
      preview: { settings: [{ key: 'disableVoN', from: exported.content.settings.disableVoN, to: 1 }] },
    });
  });

  it('records an import that failed while it changed the server, and leaves the game stopped', async () => {
    const { call, cookie, serverDir, runner, events, run, start, put, mission } = await liveSetUp();
    await start();
    const { name } = (await call('POST', '/api/packages', { label: 'export' }, cookie)).body as ConfigPackage;
    // A folder where the package has a file: the file cannot be put in place.
    fs.rmSync(path.join(serverDir, mission, 'init.c'));
    put(`${mission}/init.c/inner.c`, 'in the way');
    await call('POST', `/api/packages/${name}/stage`, undefined, cookie);
    events.length = 0;

    const failed = await run('/api/packages/staged/import', { profiles: [], keepWorld: false });
    expect(failed).toMatchObject({ state: 'stopped', startedAt: null, lastError: expect.any(String) });
    expect(events).toEqual([`operation-failed: Config package import failed: ${failed.lastError} (by boss)`]);
    expect(runner.starts).toHaveLength(1);
    expect(runner.game).toBeUndefined();
    // Once the import is over, the staged package can be discarded or tried again.
    expect((await call('DELETE', '/api/packages/staged', undefined, cookie)).status).toBe(200);
  });
});
