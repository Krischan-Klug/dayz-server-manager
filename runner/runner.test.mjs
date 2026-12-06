import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createRunner } from './runner.mjs';

/** @typedef {{ id: number, event: string, data: any }} StreamEvent */

/**
 * A stand-in for DayZServer. Prints its arguments and a line on stderr, then runs until the flag
 * file appears (exit code 3). `chatty` prints 2100 lines and ends; `stubborn` ignores SIGTERM.
 */
const GAME = `
const fs = require('node:fs');
const [flag, mode, ...args] = process.argv.slice(2);
if (mode === 'chatty') {
  for (let i = 0; i < 2100; i++) console.log('line ' + i);
} else {
  console.log('args ' + args.join(' '));
  console.error('err');
  if (mode === 'stubborn') process.on('SIGTERM', () => console.log('ignored'));
  setInterval(() => fs.existsSync(flag) && process.exit(3), 20);
}
`;

/** @type {ReturnType<typeof createRunner>[]} */
const runners = [];
afterEach(async () => {
  await Promise.all(runners.splice(0).map((runner) => runner.shutdown()));
});

/** @type {string[]} */
const roots = [];
afterAll(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

async function setup({ mode = 'normal', graceMs = 100, killAfterMs = 200, sampleMs = 5000 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dzr-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'server'));
  const game = path.join(root, 'game.cjs');
  const flag = path.join(root, 'exit');
  fs.writeFileSync(game, GAME);
  // The runner's messages and the game's output stay out of the test output; tests read the events.
  const runner = createRunner({ dataDir: root, launch: { command: process.execPath, args: [game, flag, mode] }, graceMs, killAfterMs, sampleMs, log: () => {} });
  runners.push(runner);
  const port = await runner.listen(0);
  const token = fs.readFileSync(path.join(root, 'runner-token'), 'utf8');
  const base = `http://127.0.0.1:${port}`;
  const headers = { authorization: `Bearer ${token}` };

  /**
   * @param {string} method
   * @param {string} route
   * @param {unknown} [body]
   * @returns {Promise<{ status: number, body: any }>}
   */
  const call = async (method, route, body) => {
    const response = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };

  /**
   * Reads `/events?after=` until `until` holds for the events read so far.
   * @param {number} after
   * @param {(events: StreamEvent[]) => boolean} until
   * @returns {Promise<StreamEvent[]>}
   */
  const collect = async (after, until) => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 5000);
    const response = await fetch(`${base}/events?after=${after}`, { headers, signal: abort.signal });
    /** @type {StreamEvent[]} */
    const events = [];
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for await (const bytes of /** @type {ReadableStream<Uint8Array>} */ (response.body)) {
        buffer += decoder.decode(bytes, { stream: true });
        for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
          const fields = Object.fromEntries(
            buffer
              .slice(0, end)
              .split('\n')
              .filter((line) => !line.startsWith(':'))
              .map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 2)]),
          );
          buffer = buffer.slice(end + 2);
          if (fields.id) events.push({ id: Number(fields.id), event: fields.event, data: JSON.parse(fields.data) });
        }
        if (until(events)) return events;
      }
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
    throw new Error(`Event stream ended after ${events.length} events`);
  };

  return { root, flag, runner, base, token, call, collect };
}

describe('runner', () => {
  it('requires the token, stored with mode 600', async () => {
    const { root, base, token } = await setup();
    expect((await fetch(`${base}/status`)).status).toBe(401);
    expect((await fetch(`${base}/stats`)).status).toBe(401);
    expect((await fetch(`${base}/status`, { headers: { authorization: `Bearer ${token}x` } })).status).toBe(401);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    if (process.platform !== 'win32') expect(fs.statSync(path.join(root, 'runner-token')).mode & 0o777).toBe(0o600);
  });

  it('answers the health check without the token, and nothing else', async () => {
    const { base } = await setup();
    const health = await fetch(`${base}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });
    expect((await fetch(`${base}/health`, { method: 'POST' })).status).toBe(401);
    expect((await fetch(`${base}/healthy`)).status).toBe(401);
  });

  it('starts, reports, stops and records the exit', async () => {
    const { call, collect } = await setup();
    expect((await call('GET', '/status')).body).toEqual({ running: false, pid: null, startedAt: null, exit: null, stopping: false });
    expect((await call('POST', '/stop', { signal: 'SIGTERM' })).status).toBe(409);
    expect((await call('POST', '/start', { args: 'x' })).status).toBe(400);

    const started = await call('POST', '/start', { args: ['-port=2302'] });
    expect(started.status).toBe(200);
    expect(started.body).toMatchObject({ running: true, pid: expect.any(Number), startedAt: expect.any(String), exit: null });
    expect((await call('POST', '/start', { args: [] })).status).toBe(409);

    const lines = await collect(0, (events) => events.length >= 2);
    expect(lines.map((event) => event.data).sort((a, b) => a.text.localeCompare(b.text))).toEqual([
      { text: 'args -port=2302', at: expect.any(String) },
      { text: 'err', at: expect.any(String) },
    ]);
    expect(lines[0]?.data.at >= started.body.startedAt).toBe(true);

    expect((await call('POST', '/stop', { signal: 'SIGHUP' })).status).toBe(400);
    expect((await call('POST', '/stop', { signal: 'SIGTERM' })).status).toBe(200);
    await vi.waitFor(async () => expect((await call('GET', '/status')).body).toMatchObject({ running: false, pid: null, exit: { signal: 'SIGTERM' } }), { timeout: 5000 });
    const [exit] = await collect(2, (events) => events.length >= 1);
    expect(exit).toMatchObject({ id: 3, event: 'exit', data: { code: null, signal: 'SIGTERM', at: expect.any(String), startedAt: started.body.startedAt } });
  });

  it('reports the machine and no load while no game runs', async () => {
    const { call } = await setup();
    const { status, body } = await call('GET', '/stats');
    expect(status).toBe(200);
    expect(body).toEqual({ cpu: null, memory: null, memoryTotal: expect.any(Number) });
    expect(body.memoryTotal).toBeGreaterThan(0);
  });

  // Linux only (CI runs it): the runner reads the load from /proc.
  it.skipIf(process.platform !== 'linux')("measures the game's CPU load and memory", async () => {
    const { call } = await setup({ sampleMs: 20 });
    await call('POST', '/start', { args: [] });
    await vi.waitFor(async () => expect((await call('GET', '/stats')).body).toMatchObject({ cpu: expect.any(Number), memory: expect.any(Number) }), { timeout: 5000 });
    expect((await call('GET', '/stats')).body.memory).toBeGreaterThan(1024 * 1024);
  });

  it('records the exit code of a server that ends on its own', async () => {
    const { call, flag } = await setup();
    await call('POST', '/start', { args: [] });
    fs.writeFileSync(flag, '');
    await vi.waitFor(async () => expect((await call('GET', '/status')).body).toMatchObject({ running: false, exit: { code: 3, signal: null } }), { timeout: 5000 });
  });

  it('keeps the last 2000 events and replays those after the given id', async () => {
    const { call, collect } = await setup({ mode: 'chatty' });
    await call('POST', '/start', { args: [] });
    // 2100 lines and the exit: 2101 events, of which the first 101 have left the ring once the last is in.
    await collect(0, (events) => events.at(-1)?.id === 2101);
    const all = await collect(0, (events) => events.length >= 2000);
    expect(all[0]?.id).toBe(102);
    expect(all.at(-1)?.id).toBe(2101);
    expect(all.map((event) => event.id)).toEqual(Array.from({ length: 2000 }, (_, i) => 102 + i));

    expect(await collect(2099, (events) => events.length >= 2)).toHaveLength(2);
    // An id from before a runner restart is ahead of the numbering: everything again.
    expect((await collect(5000, (events) => events.length >= 2000))[0]?.id).toBe(102);
  });

  it('on shutdown announces stopping and waits for the server to end on its own', async () => {
    const { runner, call, collect, flag } = await setup({ graceMs: 10_000, killAfterMs: 20_000 });
    await call('POST', '/start', { args: [] });
    const shutdown = runner.shutdown();
    expect((await call('GET', '/status')).body.stopping).toBe(true);
    expect((await call('POST', '/start', { args: [] })).status).toBe(409);

    // The manager would now shut the game down through RCon; here it ends through its flag file.
    const events = await collect(0, (all) => {
      if (all.some((event) => event.event === 'stopping')) fs.writeFileSync(flag, '');
      return all.some((event) => event.event === 'exit');
    });
    expect(events.map((event) => event.event).filter((name) => name !== 'line')).toEqual(['stopping', 'exit']);
    expect(events.find((event) => event.event === 'exit')?.data).toMatchObject({ code: 3 });
    await shutdown;
  });

  /**
   * Shuts the runner down once its event stream is open and returns the exit event.
   * @param {Awaited<ReturnType<typeof setup>>} instance
   */
  async function shutdownExit({ runner, collect }) {
    /** @type {Promise<void> | undefined} */
    let shutdown;
    const events = await collect(0, (all) => {
      shutdown ??= runner.shutdown();
      return all.some((event) => event.event === 'exit');
    });
    await shutdown;
    return events.find((event) => event.event === 'exit')?.data;
  }

  it('on shutdown sends SIGTERM after the grace time', async () => {
    const instance = await setup({ graceMs: 50 });
    await instance.call('POST', '/start', { args: [] });
    expect(await shutdownExit(instance)).toMatchObject({ signal: 'SIGTERM' });
  });

  // Not on Windows (CI runs it on Linux): there a process cannot ignore SIGTERM, which ends it at once.
  it.skipIf(process.platform === 'win32')('on shutdown kills a server that ignores SIGTERM, only after the kill time', async () => {
    const instance = await setup({ mode: 'stubborn', graceMs: 50, killAfterMs: 300 });
    await instance.call('POST', '/start', { args: [] });
    await instance.collect(0, (events) => events.length >= 2);
    const begun = Date.now();
    expect(await shutdownExit(instance)).toMatchObject({ signal: 'SIGKILL' });
    expect(Date.now() - begun).toBeGreaterThanOrEqual(300);
  });
});
