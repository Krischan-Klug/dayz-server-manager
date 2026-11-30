import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigStore } from '../config/store.js';
import { HttpError } from '../errors.js';
import { LogBus } from '../logs.js';
import type { Maintenance } from '../maintenance/maintenance.js';
import { SecretStore } from '../secrets.js';
import type { ServerController } from '../server/controller.js';
import type { ServerAction, SetupRequest } from '../shared/types.js';
import type { Workshop } from '../steam/workshop.js';
import { buildApp } from './app.js';
import { Auth } from './auth.js';

const GOOD_KEY = 'test-key-accepted';

const SETUP: SetupRequest = {
  steamUsername: 'steam-user',
  steamPassword: 'steam-pass-1',
  steamApiKey: '',
  adminPassword: 'admin-pass-1',
  server: { name: 'Wizard Server', maxPlayers: 40, password: '' },
};

/** The app with fakes for Steam and the server; everything else is not touched by these routes. */
function manager(envPassword = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dzm-'));
  const secrets = new SecretStore(path.join(dir, 'secrets.json'), envPassword);
  const store = new ConfigStore(path.join(dir, 'instance.yaml'), path.join(dir, 'content/content.yaml'));
  const server = { installed: false, busy: false, state: 'stopped', restartNotes: 0, markRestartNeeded: () => server.restartNotes++ };
  const steamChecks: string[] = [];
  const actions: ServerAction[] = [];
  let steamFailure: string | null = null;

  const app = buildApp({
    uiDir: path.join(dir, 'ui'),
    auth: new Auth({ keyFile: path.join(dir, 'session-key'), envPassword, checkPassword: (candidate) => secrets.checkUiPassword(candidate) }),
    secrets,
    profilesDir: dir,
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
    files: {} as never,
    economy: {} as never,
    packages: {} as never,
    events: {} as never,
    notifier: {} as never,
    backups: {} as never,
    log: new LogBus(),
  });

  const call = async (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, cookie?: string) => {
    const response = await app.inject({ method, url, payload, headers: cookie ? { cookie } : {} });
    const setCookie = response.headers['set-cookie'];
    return { status: response.statusCode, body: response.json(), cookie: typeof setCookie === 'string' ? setCookie.split(';')[0] : undefined };
  };
  const login = async (password: string) => (await call('POST', '/api/login', { password })).cookie;

  return { app, dir, secrets, store, server, steamChecks, actions, call, login, failSteam: (message: string | null) => (steamFailure = message) };
}

describe('first-run setup', () => {
  it('is open to the first visitor when UI_PASSWORD is not set, and closes once done', async () => {
    const { call, actions, store, steamChecks } = manager();
    expect((await call('GET', '/api/session')).body).toEqual({ authenticated: false, setupRequired: true, passwordFromEnv: false });
    expect((await call('GET', '/api/config')).status).toBe(401);
    expect((await call('GET', '/api/setup')).body).toMatchObject({ serverInstalled: false, steamcmdInstalled: true, server: { name: 'DayZ Server' } });
    expect((await call('POST', '/api/verify/steam', { username: 'steam-user', password: 'steam-pass-1' })).body).toEqual({ ok: true });
    expect(steamChecks).toEqual(['steam-user']);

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
    expect(secrets.summary()).toMatchObject({ uiPasswordFromEnv: true, steamUsername: 'steam-user' });
    expect((await call('PUT', '/api/accounts', { uiPassword: { current: 'env-pass-123', next: 'new-pass-123' } }, cookie)).status).toBe(409);
  });

  it('shows what Steam says about an account or key', async () => {
    const { call, failSteam } = manager();
    failSteam('Steam login failed: Steam Guard is switched on for this account');
    expect(await call('POST', '/api/verify/steam', { username: 'steam-user', password: 'steam-pass-1' })).toMatchObject({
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
  async function setUp() {
    const instance = manager();
    const { cookie } = await instance.call('POST', '/api/setup', { ...SETUP, uiPassword: 'ui-pass-123' });
    return { ...instance, cookie: cookie! };
  }

  it('never sends secrets to the browser', async () => {
    const { call, cookie } = await setUp();
    const { body } = await call('GET', '/api/accounts', undefined, cookie);
    expect(body).toEqual({ steamUsername: 'steam-user', steamPassword: true, steamApiKey: false, adminPassword: true, uiPasswordFromEnv: false });
    expect(JSON.stringify(body)).not.toMatch(/steam-pass-1|admin-pass-1/);
  });

  it('checks before saving and applies the change at once', async () => {
    const { call, cookie, secrets, steamChecks, failSteam } = await setUp();

    failSteam('Steam login failed: wrong account name or password');
    expect((await call('PUT', '/api/accounts', { steam: { username: 'other-user', password: 'other-pass' } }, cookie)).status).toBe(422);
    expect(secrets.values.steamUsername).toBe('steam-user');

    failSteam(null);
    const saved = await call('PUT', '/api/accounts', { steam: { username: 'other-user', password: 'other-pass' }, adminPassword: '' }, cookie);
    expect(saved.body).toMatchObject({ steamUsername: 'other-user', adminPassword: false });
    expect(steamChecks.at(-1)).toBe('other-user');
    expect(secrets.values).toMatchObject({ steamUsername: 'other-user', steamPassword: 'other-pass', adminPassword: '' });

    expect((await call('PUT', '/api/accounts', { steamApiKey: 'test-key-rejected' }, cookie)).status).toBe(422);
    expect((await call('PUT', '/api/accounts', { steamApiKey: GOOD_KEY }, cookie)).body).toMatchObject({ steamApiKey: true });
    expect((await call('PUT', '/api/accounts', { steamApiKey: '' }, cookie)).body).toMatchObject({ steamApiKey: false });
  });

  it('notes the changes that only the next start applies', async () => {
    const { call, cookie, server, store } = await setUp();
    const { instance, content } = store.load();

    await call('PUT', '/api/config/instance', { ...instance, restart: { ...instance.restart, times: ['06:00'] } }, cookie);
    await call('PUT', '/api/config/content', content, cookie);
    await call('PUT', '/api/accounts', { steamApiKey: GOOD_KEY }, cookie);
    await call('PUT', '/api/accounts', { adminPassword: 'admin-pass-1' }, cookie);
    expect(server.restartNotes).toBe(0);

    await call('PUT', '/api/config/instance', { ...instance, maxPlayers: 10 }, cookie);
    await call('PUT', '/api/config/content', { ...content, mission: 'empty.sahrani' }, cookie);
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
});
