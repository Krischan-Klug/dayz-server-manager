import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_INSTANCE } from '../shared/defaults.js';
import { GOOD_KEY, manager, OWNER, SETUP, setUp } from './testing.js';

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

  it('shows a Steam check while it runs, also when another one that ran at the same time ends first', async () => {
    const { call, holdSteam, code, steamChecks } = manager();
    const account = { username: 'steam_user', password: 'steam-pass-1', code };
    const progress = async () => (await call('GET', '/api/verify/steam')).body;
    const signingIn = { progress: { step: 'Signing in to Steam' } };

    const releaseFirst = holdSteam();
    const first = call('POST', '/api/verify/steam', account);
    await vi.waitFor(async () => expect(await progress()).toEqual(signingIn));
    const releaseSecond = holdSteam();
    const second = call('POST', '/api/verify/steam', { ...account, username: 'other_user' });
    await vi.waitFor(() => expect(steamChecks).toEqual(['steam_user', 'other_user']));
    releaseFirst();
    expect((await first).status).toBe(200);
    expect(await progress()).toEqual(signingIn);
    releaseSecond();
    expect((await second).status).toBe(200);
    expect(await progress()).toEqual({ progress: null });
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

  it('has a ceiling for all addresses together, and says so in the log once', async () => {
    const { call, logs } = await setUp();
    for (let client = 0; client < 10; client++) {
      await Promise.all(Array.from({ length: 10 }, () => call('POST', '/api/session', { name: 'boss', password: 'wrong-pass' }, { from: `10.0.1.${client}` })));
    }
    expect((await call('POST', '/api/session', OWNER, { from: '10.0.2.1' })).status).toBe(429);
    expect((await call('POST', '/api/session', OWNER, { from: '10.0.2.2' })).status).toBe(429);
    expect(logs.retained().filter((entry) => entry.text.startsWith('Sign-ins refused for a few minutes'))).toHaveLength(1);
  });
});
