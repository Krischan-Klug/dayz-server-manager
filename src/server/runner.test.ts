import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tempDir } from '../testing.js';
import type { GameExit, RunnerListener, RunnerStatus } from './runner.js';
import { RunnerClient } from './runner.js';

interface Runner {
  listen(port?: number): Promise<number>;
  shutdown(): Promise<void>;
}
type CreateRunner = (options: { dataDir: string; launch: { command: string; args: string[] }; graceMs?: number; log?: (text: string) => void }) => Runner;

// The runner is plain JavaScript in its own folder; the client is tested against the real one.
const { createRunner } = (await import(new URL('../../runner/runner.mjs', import.meta.url).href)) as { createRunner: CreateRunner };

/** A stand-in for DayZServer: prints its arguments and runs until signalled. */
const GAME = ['-e', "console.log('args ' + process.argv.slice(1).join(' ')); setInterval(() => {}, 1000)", '--'];

/** Records what the client reports. */
function recorder() {
  const seen = { connected: [] as RunnerStatus[], disconnected: [] as string[], lines: [] as string[], times: [] as string[], exits: [] as GameExit[], stopping: 0 };
  const listener: RunnerListener = {
    connected: (status) => seen.connected.push(status),
    disconnected: (reason) => seen.disconnected.push(reason),
    line: (text, at) => {
      seen.lines.push(text);
      seen.times.push(at);
    },
    exit: (exit) => seen.exits.push(exit),
    stopping: () => seen.stopping++,
  };
  return { seen, listener };
}

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

async function setup() {
  const dataDir = tempDir();
  fs.mkdirSync(path.join(dataDir, 'server'));
  const runner = createRunner({ dataDir, launch: { command: process.execPath, args: GAME }, graceMs: 50, log: () => {} });
  cleanup.push(() => runner.shutdown());
  const port = await runner.listen(0);
  const token = fs.readFileSync(path.join(dataDir, 'runner-token'), 'utf8');
  const url = `http://127.0.0.1:${port}`;
  const client = new RunnerClient({ url, token, retryMs: 20 });
  cleanup.push(() => client.close());
  const { seen, listener } = recorder();
  return { url, token, runner, client, seen, listener };
}

describe('RunnerClient', () => {
  it('starts and stops the server and follows its output and exit', async () => {
    const { client, seen, listener } = await setup();
    client.watch(listener);
    await vi.waitFor(() => expect(client.reachable).toBe(true));
    expect(seen.connected).toEqual([{ running: false, pid: null, startedAt: null, exit: null, stopping: false }]);

    expect(await client.stats()).toMatchObject({ cpu: null, memory: null, memoryTotal: expect.any(Number) });
    const status = await client.start(['-port=2302']);
    expect(status).toMatchObject({ running: true, startedAt: expect.any(String) });
    await expect(client.start([])).rejects.toMatchObject({ status: 409, message: 'Server container: The server is already running' });
    await vi.waitFor(() => expect(seen.lines).toEqual(['args -port=2302']));

    await client.stop('SIGTERM');
    // The exit names its run by the start time the run had.
    await vi.waitFor(() => expect(seen.exits).toEqual([{ code: null, signal: 'SIGTERM', at: expect.any(String), startedAt: status.startedAt }]));
    expect(seen.exits[0]!.at >= status.startedAt!).toBe(true);
    await expect(client.stop('SIGTERM')).rejects.toMatchObject({ status: 409 });
  });

  it('replays what happened before it connected, with the original times, and reports the runner shutting down', async () => {
    const { url, token, runner, client, seen, listener } = await setup();
    const { startedAt } = await client.start([]);
    expect(await client.status()).toMatchObject({ running: true, startedAt });
    // Another client sees the line arrive, so it is in the runner's ring before this one connects.
    const probe = new RunnerClient({ url, token });
    const probed = recorder();
    probe.watch(probed.listener);
    await vi.waitFor(() => expect(probed.seen.lines).toEqual(['args ']));
    probe.close();
    const watched = new Date().toISOString();
    client.watch(listener);
    await vi.waitFor(() => expect(seen.lines).toEqual(['args ']));
    expect(seen.connected[0]).toMatchObject({ running: true });
    expect(seen.times[0]! >= startedAt! && seen.times[0]! < watched).toBe(true);

    await runner.shutdown();
    expect(seen.stopping).toBe(1);
    await vi.waitFor(() => expect(seen.disconnected).toHaveLength(1));
    expect(seen.exits).toHaveLength(1);
    expect(client.reachable).toBe(false);
  });

  it('reports an unreachable runner once and fails operations clearly', async () => {
    const client = new RunnerClient({ url: 'http://127.0.0.1:9', token: 'x', retryMs: 10 });
    cleanup.push(() => client.close());
    const { seen, listener } = recorder();
    const attempts = vi.spyOn(globalThis, 'fetch');
    cleanup.push(() => attempts.mockRestore());
    client.watch(listener);
    // Reported once, however often it tries again.
    await vi.waitFor(() => expect(attempts.mock.calls.length).toBeGreaterThanOrEqual(5));
    expect(seen.disconnected).toEqual(['The server container is not reachable at http://127.0.0.1:9']);
    expect(client.reachable).toBe(false);
    await expect(client.start([])).rejects.toMatchObject({ status: 503 });
  });

  it('is rejected with a wrong token', async () => {
    const { url } = await setup();
    const client = new RunnerClient({ url, token: 'wrong' });
    await expect(client.start([])).rejects.toMatchObject({ status: 401, message: 'Server container: Unauthorized' });
  });
});
