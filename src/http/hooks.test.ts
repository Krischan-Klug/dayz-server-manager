import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { manager, SETUP, setUp } from './testing.js';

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
