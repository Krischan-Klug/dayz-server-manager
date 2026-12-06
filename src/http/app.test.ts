// The API as a whole: which routes there are, who may use each, and what every request goes through.
// The routes of each topic are tested next to them, all on the harness in testing.ts.
import fs from 'node:fs';
import path from 'node:path';
import type { HTTPMethods } from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { GOOD_KEY, manager, OWNER, PLAYER_GUID, setUp, STEAM_ID } from './testing.js';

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
