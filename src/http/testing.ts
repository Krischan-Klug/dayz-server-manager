// The harness of the HTTP tests: a manager on real stores in a temp folder, around a stand-in game
// or the real controller on an in-memory runner, and how the tests call it. Not part of the build
// (see tsconfig.build.json).
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, vi } from 'vitest';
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
import { KnownPlayers } from '../players/known.js';
import { PlayerTracker } from '../players/tracker.js';
import { ServerController } from '../server/controller.js';
import type { Role } from '../shared/roles.js';
import type { Backup, ConfigPackage, Origin, ServerAction, SetupRequest, Status } from '../shared/types.js';
import { SteamGuardRequired } from '../steam/steamcmd.js';
import type { Workshop } from '../steam/workshop.js';
import { CHEAP_PASSWORDS, FakeRunner, tempDir } from '../testing.js';
import { UserStore } from '../users.js';
import { buildApp } from './app.js';
import { Auth } from './auth.js';

export const GOOD_KEY = 'test-key-accepted';
export const PLAYER_GUID = '0123456789abcdef0123456789abcdef';
export const OTHER_GUID = 'fedcba9876543210fedcba9876543210';
/** A made-up Steam64 ID */
export const STEAM_ID = '76561190000000001';
/** The answer to an operation while another one runs */
export const BUSY = { status: 409, body: { error: 'Another operation is in progress' } };
const SNAPSHOT: ServerSnapshot = { name: 'Test', state: 'running', players: 0, maxPlayers: 40, restart: null, build: null };

export const OWNER = { name: 'boss', password: 'owner-pass-1' };
export const SETUP: SetupRequest = {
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
  const users = new UserStore(path.join(dir, 'users.json'), envPassword, CHEAP_PASSWORDS);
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
  /** A look for the latest game build waits for this, as behind a SteamCMD run in front of it */
  let buildGate: Promise<void> | undefined;
  let latestBuild = '100';
  const steam = {
    configured: true,
    modDir: (id: string) => path.join(dir, 'workshop', id),
    installedBuild: () => '100',
    installedMods: () => new Map<string, number>(),
    latestBuild: async () => {
      await buildGate;
      return latestBuild;
    },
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
    /** Holds every look for the latest game build until the returned function is called, which lets Steam answer `build`. */
    holdBuildCheck: (build: string) => {
      let release!: () => void;
      buildGate = new Promise<void>((resolve) => (release = resolve));
      return () => {
        latestBuild = build;
        buildGate = undefined;
        release();
      };
    },
  };
}

/** The app around a foundation and a game, with a fake Steam login check and Workshop, and how the tests call it. */
function serve({ dir, serverDir, accounts, users, store, files, logs, eventLog, backups, packages, crashes }: Foundation, game: Game, envPassword: string, secureCookies: boolean, allowPrivateHooks: boolean) {
  const { controller, maintenance } = game;
  const known = new KnownPlayers(path.join(dir, 'players.json'), () => {});
  known.left({ slot: 3, name: 'Cheater', guid: OTHER_GUID, since: new Date().toISOString() });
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
    economy: new Economy(files, () => store.load().content, (id) => path.join(dir, 'workshop', id), (content) => void store.saveContent(content)),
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
export function manager(envPassword = '', secureCookies = false, allowPrivateHooks = true) {
  const base = foundation(envPassword);
  const game = standInGame();
  return { ...base, ...game, ...serve(base, game, envPassword, secureCookies, allowPrivateHooks) };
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
export const setUp = (envPassword = '', secureCookies = false) => ownedBy(manager(envPassword, secureCookies));

/**
 * A manager that is set up, around the real controller on an in-memory runner: an installed server
 * with a mission, a world, profiles/ and access lists, stopped until a test starts it. Paths of
 * the file helpers are relative to the server folder.
 */
export async function liveSetUp() {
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
