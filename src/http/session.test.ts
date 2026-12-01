import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigFiles } from '../config/files.js';
import { ConfigStore } from '../config/store.js';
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
import type { ServerAction, SetupRequest } from '../shared/types.js';
import type { Fetch, Workshop } from '../steam/workshop.js';
import { buildApp } from './app.js';
import { Auth } from './auth.js';

const GOOD_KEY = 'test-key-accepted';
const PLAYER_GUID = '0123456789abcdef0123456789abcdef';
const OTHER_GUID = 'fedcba9876543210fedcba9876543210';
/** A made-up Steam64 ID */
const STEAM_ID = '76561190000000001';
const SNAPSHOT: ServerSnapshot = { name: 'Test', state: 'running', players: 0, maxPlayers: 40, restart: null, build: null };

const SETUP: SetupRequest = {
  steamUsername: 'steam_user',
  steamPassword: 'steam-pass-1',
  steamApiKey: '',
  adminPassword: 'admin-pass-1',
  server: { name: 'Wizard Server', maxPlayers: 40, password: '' },
};

interface CallOptions {
  cookie?: string;
  headers?: Record<string, string>;
  /** The client's address */
  from?: string;
}

/** The app with fakes for Steam and the server, and real config files and crash reports. */
function manager(envPassword = '', secureCookies = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dzm-'));
  const secrets = new SecretStore(path.join(dir, 'secrets.json'), envPassword);
  const store = new ConfigStore(path.join(dir, 'instance.yaml'), path.join(dir, 'content/content.yaml'));
  const rcon: string[] = [];
  const events: string[] = [];
  const server = {
    installed: false,
    busy: false,
    state: 'stopped',
    restartNotes: 0,
    markRestartNeeded: () => server.restartNotes++,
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
  const logs = new LogBus();
  let steamFailure: string | null = null;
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
    auth: new Auth({ keyFile: path.join(dir, 'session-key'), envPassword, checkPassword: (candidate) => secrets.checkUiPassword(candidate) }),
    trustProxy: false,
    secureCookies,
    secrets,
    store,
    steam: {
      installed: true,
      checkLogin: async ({ username }) => {
        steamChecks.push(username);
        if (steamFailure) throw new Error(steamFailure);
      },
    },
    workshop: {
      checkKey: async (key: string) => {
        if (key !== GOOD_KEY) throw new HttpError(422, 'Steam rejected the Steam Web API key');
      },
    } as unknown as Workshop,
    controller: server as unknown as ServerController,
    maintenance: { act: async (action: ServerAction) => void actions.push(action) } as unknown as Maintenance,
    files: new ConfigFiles(path.join(dir, 'content/files'), path.join(dir, 'server'), path.join(dir, 'applied.json'), () => store.load().content.mission),
    economy: {} as never,
    packages: {} as never,
    events: { record: (type: string, text: string) => events.push(`${type}: ${text}`) } as unknown as EventLog,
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
      host: { stats: async () => ({ cpu: 12.5, memory: 1024, cores: 2, memoryTotal: 4096 }) },
      players: () => 1,
      record: () => {},
      log: () => {},
    }),
  });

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
  const login = async (password: string, from?: string) => (await call('POST', '/api/login', { password }, { from })).cookie;

  return { app, dir, secrets, store, server, rcon, events, hookRequests, steamChecks, actions, crashes, logs, call, login, failSteam: (message: string | null) => (steamFailure = message) };
}

/** A manager that is set up, with a session. */
async function setUp(envPassword = '', secureCookies = false) {
  const instance = manager(envPassword, secureCookies);
  const { cookie } = await instance.call('POST', '/api/setup', { ...SETUP, uiPassword: 'ui-pass-123' });
  return { ...instance, cookie: cookie! };
}

describe('first-run setup', () => {
  it('is open to the first visitor when UI_PASSWORD is not set, and closes once done', async () => {
    const { call, actions, store, steamChecks } = manager();
    expect((await call('GET', '/api/session')).body).toEqual({ authenticated: false, setupRequired: true, passwordFromEnv: false });
    expect((await call('GET', '/api/config')).status).toBe(401);
    expect((await call('GET', '/api/setup')).body).toMatchObject({ serverInstalled: false, steamcmdInstalled: true, server: { name: 'DayZ Server' } });
    expect((await call('POST', '/api/verify/steam', { username: 'steam_user', password: 'steam-pass-1' })).body).toEqual({ ok: true });
    expect(steamChecks).toEqual(['steam_user']);

    expect((await call('POST', '/api/setup', SETUP)).body).toEqual({ error: 'Choose a manager password' });
    expect((await call('POST', '/api/setup', { ...SETUP, uiPassword: 'short' })).status).toBe(400);
    expect((await call('POST', '/api/setup', { ...SETUP, uiPassword: 'ui-pass-123', steamUsername: '', steamPassword: '' })).body).toEqual({
      error: 'A Steam account is needed to install the server',
    });

    const done = await call('POST', '/api/setup', { ...SETUP, uiPassword: 'ui-pass-123' });
    expect(done.status).toBe(200);
    expect(done.cookie).toMatch(/^dzm_session=/);
    expect(actions).toEqual(['start']);
    expect(store.load().instance).toMatchObject({ name: 'Wizard Server', maxPlayers: 40 });
    expect((await call('GET', '/api/session', undefined, done.cookie)).body).toEqual({ authenticated: true, setupRequired: false, passwordFromEnv: false });

    // Closed now: nothing open without a session, and a second setup is refused.
    expect((await call('POST', '/api/setup', { ...SETUP, uiPassword: 'other-pass-1' })).status).toBe(401);
    expect((await call('POST', '/api/verify/steam', { username: 'a', password: 'b' })).status).toBe(401);
    expect((await call('POST', '/api/setup', { ...SETUP, uiPassword: 'other-pass-1' }, done.cookie)).status).toBe(409);

    // Without a Steam account once the server is installed.
    const installed = manager();
    installed.server.installed = true;
    expect((await installed.call('POST', '/api/setup', { ...SETUP, steamUsername: '', steamPassword: '', uiPassword: 'ui-pass-123' })).status).toBe(200);
    expect(installed.secrets.summary().steamPassword).toBe(false);
  });

  it('needs the login first when UI_PASSWORD is set', async () => {
    const { call, login, secrets } = manager('env-pass-123');
    expect((await call('GET', '/api/session')).body).toEqual({ authenticated: false, setupRequired: true, passwordFromEnv: true });
    expect((await call('GET', '/api/setup')).status).toBe(401);
    expect((await call('POST', '/api/setup', SETUP)).status).toBe(401);

    const cookie = await login('env-pass-123');
    expect((await call('POST', '/api/setup', SETUP, cookie)).status).toBe(200);
    expect(secrets.summary()).toMatchObject({ uiPasswordFromEnv: true, steamUsername: 'steam_user' });
    expect((await call('PUT', '/api/accounts', { uiPassword: { current: 'env-pass-123', next: 'new-pass-123' } }, cookie)).status).toBe(409);
  });

  it('shows what Steam says about an account or key', async () => {
    const { call, failSteam } = manager();
    failSteam('Steam login failed: Steam Guard is switched on for this account');
    expect(await call('POST', '/api/verify/steam', { username: 'steam_user', password: 'steam-pass-1' })).toMatchObject({
      status: 422,
      body: { error: 'Steam login failed: Steam Guard is switched on for this account' },
    });
    expect((await call('POST', '/api/verify/api-key', { key: GOOD_KEY })).body).toEqual({ ok: true });
    expect(await call('POST', '/api/verify/api-key', { key: 'test-key-rejected' })).toMatchObject({ status: 422 });
  });

  it('limits the open routes', async () => {
    const { call } = manager();
    for (let attempt = 0; attempt < 20; attempt++) await call('POST', '/api/verify/api-key', { key: GOOD_KEY });
    expect((await call('POST', '/api/verify/api-key', { key: GOOD_KEY })).status).toBe(429);
  });
});

describe('accounts', () => {
  it('never sends secrets to the browser', async () => {
    const { call, cookie } = await setUp();
    const { body } = await call('GET', '/api/accounts', undefined, cookie);
    expect(body).toEqual({ steamUsername: 'steam_user', steamPassword: true, steamApiKey: false, adminPassword: true, uiPasswordFromEnv: false });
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

  it('ends every other session when the password changes', async () => {
    const { call, login, cookie } = await setUp();
    const other = await login('ui-pass-123');
    expect((await call('PUT', '/api/accounts', { uiPassword: { current: 'wrong-pass', next: 'new-pass-123' } }, cookie)).status).toBe(403);

    const changed = await call('PUT', '/api/accounts', { uiPassword: { current: 'ui-pass-123', next: 'new-pass-123' } }, cookie);
    expect(changed.status).toBe(200);
    expect((await call('GET', '/api/accounts', undefined, other)).status).toBe(401);
    expect((await call('GET', '/api/accounts', undefined, cookie)).status).toBe(401);
    expect((await call('GET', '/api/accounts', undefined, changed.cookie)).status).toBe(200);
    expect(await login('ui-pass-123')).toBeUndefined();
    expect(await login('new-pass-123')).toMatch(/^dzm_session=/);
  });

  it('signs out everywhere on request', async () => {
    const { call, login, cookie } = await setUp();
    const other = await login('ui-pass-123');
    const out = await call('POST', '/api/logout/all', undefined, cookie);
    expect(out.status).toBe(200);
    expect(out.setCookie).toMatch(/^dzm_session=;.*Max-Age=0/);
    expect((await call('GET', '/api/accounts', undefined, cookie)).status).toBe(401);
    expect((await call('GET', '/api/accounts', undefined, other)).status).toBe(401);
    expect((await call('POST', '/api/logout/all')).status).toBe(401);
  });

  it('marks the cookie Secure behind HTTPS, or always with COOKIE_SECURE', async () => {
    const plain = manager();
    expect((await plain.call('POST', '/api/setup', { ...SETUP, uiPassword: 'ui-pass-123' })).setCookie).not.toContain('Secure');
    expect((await plain.call('POST', '/api/login', { password: 'ui-pass-123' }, { headers: { 'x-forwarded-proto': 'https' } })).setCookie).toContain('; Secure');
    const forced = await setUp('', true);
    expect((await forced.call('POST', '/api/login', { password: 'ui-pass-123' })).setCookie).toContain('; Secure');
  });
});

describe('login throttling', () => {
  it('counts parallel attempts and limits each client address on its own', async () => {
    const { call } = await setUp();
    const attempts = await Promise.all(Array.from({ length: 15 }, () => call('POST', '/api/login', { password: 'wrong-pass' }, { from: '10.0.0.1' })));
    expect(attempts.filter((attempt) => attempt.status === 401)).toHaveLength(10);
    expect(attempts.filter((attempt) => attempt.status === 429)).toHaveLength(5);
    expect((await call('POST', '/api/login', { password: 'ui-pass-123' }, { from: '10.0.0.1' })).status).toBe(429);
    // Someone else is not locked out.
    expect((await call('POST', '/api/login', { password: 'ui-pass-123' }, { from: '10.0.0.2' })).status).toBe(200);
  });

  it('has a ceiling for all addresses together', async () => {
    const { call } = await setUp();
    for (let client = 0; client < 10; client++) {
      await Promise.all(Array.from({ length: 10 }, () => call('POST', '/api/login', { password: 'wrong-pass' }, { from: `10.0.1.${client}` })));
    }
    expect((await call('POST', '/api/login', { password: 'ui-pass-123' }, { from: '10.0.2.1' })).status).toBe(429);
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
    expect((await call('POST', '/api/login', { password: 'ui-pass-123' }, { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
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
    expect((await call('POST', '/api/login', { password: 'x'.repeat(20_000) })).status).toBe(413);
    const { instance, revisions } = store.load();
    const large = { revision: revisions.instance, instance: { ...instance, name: 'x'.repeat(2_000_000) } };
    expect((await call('PUT', '/api/config/instance', large, cookie)).status).toBe(413);
    // A large config file still fits.
    expect((await call('PUT', '/api/files/content?path=profiles/big.txt', { content: 'x'.repeat(3_000_000) }, cookie)).status).toBe(200);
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
});

describe('hooks', () => {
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
    expect(events).toEqual(['kicked: Kicked Survivor: Rule 3']);
    expect((await call('POST', '/api/players/0/kick', { reason: 'x' }, cookie)).status).toBe(400);

    expect((await call('POST', '/api/players/0/message', { guid: PLAYER_GUID, message: 'Hi\nthere' }, cookie)).status).toBe(200);
    expect(rcon.at(-1)).toBe('say 0 Hi there');
    expect((await call('POST', '/api/players/message', { message: 'Welcome to {serverName}' }, cookie)).status).toBe(200);
    expect(rcon.at(-1)).toBe('say -1 Welcome to Wizard Server');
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
    expect(events).toEqual([`banned: Banned ${PLAYER_GUID} for 1 hour: Spam`,`banned: Banned ${battlEyeGuid(STEAM_ID)} permanently`]);

    expect((await call('DELETE', `/api/players/bans/1?id=${OTHER_GUID}`, undefined, cookie)).status).toBe(409);
    expect((await call('DELETE', `/api/players/bans/0?id=${OTHER_GUID}`, undefined, cookie)).status).toBe(200);
    expect(rcon.slice(-2)).toEqual(['removeBan 0', 'writeBans']);
    expect(events.at(-1)).toBe('unbanned: Unbanned Cheater');
  });

  it('edits the whitelist and the priority queue', async () => {
    const { call, cookie } = await setUp();
    expect((await call('PUT', '/api/players/whitelist', [{ id: STEAM_ID, note: 'Friend' }], cookie)).body).toEqual([
      { id: expect.stringMatching(/^[\w-]{43}=$/), note: 'Friend', steam64: STEAM_ID },
    ]);
    expect((await call('PUT', '/api/players/whitelist', [{ id: 'nope', note: '' }], cookie)).status).toBe(400);
    expect((await call('PUT', '/api/players/priority', [STEAM_ID, STEAM_ID], cookie)).body).toEqual([STEAM_ID]);
    expect((await call('GET', '/api/players/priority', undefined, cookie)).body).toEqual([STEAM_ID]);
  });
});

describe('config file syntax on save', () => {
  it('refuses XML and JSON that is not well-formed, unless saved anyway', async () => {
    const { call, cookie, dir } = await setUp();
    const save = (file: string, content: string, force?: boolean) => call('PUT', `/api/files/content?path=${file}`, { content, force }, cookie);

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
});

describe('crash reports', () => {
  it('lists, shows and downloads the reports', async () => {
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
    crashes.record(startedAt.toISOString(), { code: null, signal: 'SIGSEGV', at: new Date().toISOString() });

    const list = await call('GET', '/api/crashes', undefined, cookie);
    expect(list.body).toEqual([{ name: expect.stringMatching(/\.md$/), at: expect.any(String), uptime: '1 h 0 min', exit: 'signal SIGSEGV' }]);
    const { name } = (list.body as { name: string }[])[0]!;

    const report = await call('GET', `/api/crashes/${name}`, undefined, cookie);
    expect(report.headers['content-type']).toContain('text/markdown');
    const text = String(report.body);
    for (const part of ['- Game build: 100', '- Mission: empty.sahrani', 'CF (@cf, 1559212036)', 'line 100\n', 'line 399', 'Access violation', '- DayZServer_x64.mdmp']) {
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
    expect(day.body).toMatchObject({ disk: { free: expect.any(Number), total: expect.any(Number), low: expect.any(Boolean) }, memoryTotal: null, cores: null });
    expect((day.body as { samples: unknown[] }).samples).toHaveLength(288);
    expect((await call('GET', '/api/metrics', undefined, cookie)).body).toMatchObject({ samples: expect.any(Array) });
    expect((await call('GET', '/api/metrics?range=2d', undefined, cookie)).status).toBe(400);
  });
});
