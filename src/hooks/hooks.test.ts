import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { HookInput } from '../shared/hooks.js';
import type { Fetch } from '../steam/workshop.js';
import { settle, tempDir } from '../testing.js';
import type { ServerSnapshot } from './format.js';
import { Hooks } from './hooks.js';
import { HookQueue } from './queue.js';
import { HookStore } from './store.js';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const DISCORD = 'https://discord.test/api/webhooks/1/token-a';
const WEBHOOK = 'https://hooks.test/in/token-b';

interface Request {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  redirect: RequestRedirect | undefined;
}


/** Hooks with a fake fetch that answers from `answers` in turn (204 when they run out) and a sleep that only records. */
function setup(answers: (() => Promise<Response> | Response)[] = []) {
  const dir = tempDir();
  const file = path.join(dir, 'hooks.json');
  const requests: Request[] = [];
  const sleeps: number[] = [];
  const logs: string[] = [];
  const server: ServerSnapshot = { name: 'Test Island', state: 'running', players: 3, maxPlayers: 40, restart: null, build: '1.29.1' };
  const fetchFn: Fetch = async (url, init) => {
    requests.push({
      url,
      method: init.method!,
      headers: init.headers as Record<string, string>,
      body: JSON.parse(String(init.body)),
      redirect: init.redirect,
    });
    return (answers.shift() ?? (() => new Response(null, { status: 204 })))();
  };
  const store = new HookStore(file);
  const hooks = new Hooks({
    store,
    instance: () => 'Test Island',
    server: () => server,
    log: (text) => logs.push(text),
    fetch: fetchFn,
    sleep: async (ms) => void sleeps.push(ms),
    now: () => NOW,
  });
  const add = (input: Partial<HookInput> = {}) =>
    hooks.create({ name: 'Hook', kind: 'discord', url: DISCORD, events: ['crashed', 'player-killed'], enabled: true, ...input });
  return { hooks, store, file, add, requests, sleeps, logs, server };
}

describe('Hooks', () => {
  it('posts a Discord embed and a signed JSON payload to the hooks subscribed', async () => {
    const { hooks, add, requests } = setup();
    add({ name: 'Discord' });
    add({ name: 'Webhook', kind: 'webhook', url: WEBHOOK, secret: 'shared-secret', status: true });
    add({ name: 'Off', enabled: false });
    add({ name: 'Other events', events: ['started'] });

    hooks.emit('crashed', 'Crashed. Starting again in 10 s');
    hooks.emit('player-killed', 'Ann was killed by Bob', { victim: 'Ann', killer: 'Bob' });
    hooks.emit('stopped', 'Server stopped');
    await vi.waitFor(() => expect(requests).toHaveLength(4));
    await settle();

    // Each hook has its own queue: they send side by side.
    expect(requests.map((request) => [request.url, request.method])).toEqual([
      [DISCORD, 'POST'],
      [WEBHOOK, 'POST'],
      [DISCORD, 'POST'],
      [WEBHOOK, 'POST'],
    ]);
    const [discord] = requests;
    expect(discord!.redirect).toBe('manual');
    expect(discord!.headers).toMatchObject({ 'content-type': 'application/json', 'user-agent': 'dayz-server-manager' });
    expect(discord!.body).toEqual({
      embeds: [
        { title: 'Server crashed', description: 'Crashed. Starting again in 10 s', color: 0xe74c3c, footer: { text: 'Test Island' }, timestamp: NOW.toISOString() },
      ],
      allowed_mentions: { parse: [] },
    });

    const webhook = requests[3]!;
    expect(webhook.body).toEqual({
      event: 'player-killed',
      text: 'Ann was killed by Bob',
      at: NOW.toISOString(),
      instance: 'Test Island',
      data: { victim: 'Ann', killer: 'Bob' },
    });
    const raw = JSON.stringify(webhook.body);
    const timestamp = String(NOW.getTime() / 1000);
    expect(webhook.headers['x-signature-timestamp']).toBe(timestamp);
    expect(webhook.headers['x-signature-256']).toBe(`sha256=${createHmac('sha256', 'shared-secret').update(`${timestamp}.${raw}`).digest('hex')}`);
    expect(requests[0]!.headers['x-signature-256']).toBeUndefined();
  });

  it('names the user who caused an event', async () => {
    const { hooks, add, requests } = setup();
    add({ events: ['kicked'] });
    add({ kind: 'webhook', url: WEBHOOK, events: ['kicked'] });
    hooks.emit('kicked', 'Kicked Ann', { name: 'Ann', by: 'mia' });
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[0]!.body).toMatchObject({ embeds: [{ fields: [{ name: 'By', value: 'mia', inline: true }] }] });
    expect(requests[1]!.body).toMatchObject({ data: { name: 'Ann', by: 'mia' } });
  });

  it('never returns a URL or secret, and keeps them when an update leaves them out', () => {
    const { hooks, file, add } = setup();
    const hook = add({ kind: 'webhook', url: WEBHOOK, secret: 'shared-secret', status: true });
    expect(hook).toEqual({
      id: hook.id,
      name: 'Hook',
      kind: 'webhook',
      host: 'hooks.test',
      events: ['crashed', 'player-killed'],
      enabled: true,
      secretSet: true,
      // Discord only
      status: false,
      last: null,
    });
    expect(hooks.update(hook.id, { name: 'Renamed', secret: undefined }).changed).toBe(true);
    expect(hooks.update(hook.id, { name: 'Renamed', url: WEBHOOK }).changed).toBe(false);
    expect(hooks.list()[0]).toMatchObject({ name: 'Renamed', secretSet: true });
    expect(JSON.stringify(hooks.list())).not.toMatch(/token-b|shared-secret/);
    expect(new HookStore(file).get(hook.id)).toMatchObject({ url: WEBHOOK, secret: 'shared-secret' });
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);

    hooks.update(hook.id, { secret: '' });
    expect(hooks.list()[0]!.secretSet).toBe(false);
    // A Discord hook keeps no secret.
    hooks.update(hook.id, { kind: 'discord', secret: 'ignored' });
    expect(new HookStore(file).get(hook.id).secret).toBe('');
  });

  it('retries failures and 5xx with a backoff, waits as a 429 asks, and gives up after three attempts', async () => {
    const offline = () => Promise.reject(new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND discord.test') }));
    const { hooks, add, requests, sleeps, logs } = setup([
      () => new Response(null, { status: 502 }),
      () => Response.json({ message: 'You are being rate limited.', retry_after: 2.5 }, { status: 429 }),
      () => new Response(null, { status: 204 }),
      () => Response.json({ message: 'Unknown Webhook', code: 10015 }, { status: 404 }),
      offline,
      offline,
      offline,
    ]);
    const { id } = add();

    expect(await hooks.test(id)).toEqual({ at: NOW.toISOString(), ok: true, detail: 'HTTP 204' });
    expect(sleeps).toEqual([1000, 2500]);
    expect(requests[0]!.body).toMatchObject({ embeds: [{ title: 'Test', description: 'Test from the DayZ server manager' }] });

    // A 4xx other than 429 is final.
    expect(await hooks.test(id)).toMatchObject({ ok: false, detail: 'HTTP 404: Unknown Webhook' });
    expect(requests).toHaveLength(4);

    expect(await hooks.test(id)).toMatchObject({ ok: false, detail: 'Not reachable: getaddrinfo ENOTFOUND discord.test' });
    expect(requests).toHaveLength(7);
    expect(sleeps.slice(2)).toEqual([1000, 2000]);
    expect(hooks.list()[0]!.last).toEqual({ at: NOW.toISOString(), ok: false, detail: 'Not reachable: getaddrinfo ENOTFOUND discord.test' });

    hooks.emit('crashed', 'x');
    hooks.emit('crashed', 'y');
    await vi.waitFor(() => expect(requests).toHaveLength(9));
    await settle();
    // The same failure again is not logged again.
    expect(logs).toEqual(['Hook "Hook" failed: HTTP 404: Unknown Webhook', 'Hook "Hook" failed: Not reachable: getaddrinfo ENOTFOUND discord.test']);
  });

  it('keeps one live status message: created once, edited only on change, created anew when deleted', async () => {
    const { hooks, store, add, requests, server } = setup([
      () => Response.json({ id: '111' }),
      () => Response.json({ id: '111' }),
      () => Response.json({ message: 'Unknown Message' }, { status: 404 }),
      () => Response.json({ id: '222' }),
    ]);
    const { id } = add({ events: [], status: true });
    add({ name: 'Without status' });

    await hooks.updateStatus();
    expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual([`POST ${DISCORD}?wait=true`]);
    expect(requests[0]!.body).toEqual({
      embeds: [
        {
          title: 'Test Island',
          color: 0x2ecc71,
          fields: [
            { name: 'State', value: 'Running', inline: true },
            { name: 'Players', value: '3 / 40', inline: true },
            { name: 'Game build', value: '1.29.1', inline: true },
            { name: 'Next restart', value: 'None planned' },
          ],
          footer: { text: 'Updated' },
          timestamp: NOW.toISOString(),
        },
      ],
      allowed_mentions: { parse: [] },
    });
    expect(store.get(id).statusMessage).toBe('111');

    await hooks.updateStatus();
    expect(requests).toHaveLength(1);

    server.players = 4;
    server.restart = { at: '2026-12-01T16:00:00.000Z', reasons: [{ kind: 'schedule' }] };
    await hooks.updateStatus();
    expect(requests[1]!.method).toBe('PATCH');
    expect(requests[1]!.url).toBe(`${DISCORD}/messages/111`);
    expect(requests[1]!.body).toMatchObject({
      embeds: [{ fields: [{}, { value: '4 / 40' }, {}, { value: '<t:1796140800:t>, scheduled restart' }] }],
    });

    // Deleted in Discord: a new message takes its place.
    server.players = 5;
    await hooks.updateStatus();
    expect(requests.slice(2).map((request) => `${request.method} ${request.url}`)).toEqual([`PATCH ${DISCORD}/messages/111`, `POST ${DISCORD}?wait=true`]);
    expect(store.get(id).statusMessage).toBe('222');

    // A new URL forgets the message of the old webhook.
    hooks.update(id, { url: `${DISCORD}-new` });
    expect(store.get(id).statusMessage).toBeNull();
  });

  it('logs a failed status update instead of rejecting, and an event it cannot send', async () => {
    const { hooks, store, add, logs } = setup([() => Response.json({ id: '111' })]);
    add({ events: ['crashed'], status: true });
    store.setStatusMessage = () => {
      throw new Error('ENOSPC: no space left on device');
    };
    await expect(hooks.updateStatus()).resolves.toBeUndefined();
    expect(logs).toEqual(['Live status not updated: ENOSPC: no space left on device']);

    const fail = (message: string) => () => {
      throw new Error(message);
    };
    const broken = new Hooks({ store, instance: fail('instance.yaml is broken'), server: fail('not asked'), log: (text) => logs.push(text) });
    broken.emit('crashed', 'Crashed');
    expect(logs.at(-1)).toBe('Hooks not sent for "Crashed": instance.yaml is broken');
  });
});

describe('HookQueue', () => {
  it('sends one request at a time and drops the oldest waiting beyond its capacity', async () => {
    let release = () => {};
    const sent: string[] = [];
    const queue = new HookQueue({
      capacity: 2,
      sleep: async () => {},
      fetch: async (url) => {
        sent.push(url);
        if (url === 'https://q.test/1') await new Promise<void>((resolve) => (release = resolve));
        return new Response(null, { status: 204 });
      },
    });
    const request = (n: number) => ({ method: 'POST' as const, url: `https://q.test/${n}`, headers: {}, body: '{}' });

    const results = [1, 2, 3, 4].map((n) => queue.send(request(n)));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await settle();
    expect(sent).toEqual(['https://q.test/1']);
    release();
    const outcomes = await Promise.all(results);
    expect(outcomes.map((outcome) => outcome.detail)).toEqual(['HTTP 204', 'Dropped: too many requests waiting', 'HTTP 204', 'HTTP 204']);
    expect(sent).toEqual(['https://q.test/1', 'https://q.test/3', 'https://q.test/4']);
  });
});
