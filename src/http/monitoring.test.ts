import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setUp } from './testing.js';

const servers: { close: () => Promise<unknown> }[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

/** A manager that is set up and listens on a free port, and how a test opens the live log there like a browser. */
async function listening() {
  const instance = await setUp();
  const { app } = instance;
  await app.listen({ port: 0, host: '127.0.0.1' });
  servers.push(app);
  const { port } = app.server.address() as AddressInfo;
  /** Opens the live log; `text` is what arrived so far, `ended` settles once the manager ends the stream. */
  const openLog = (cookie: string) =>
    new Promise<{ response: http.IncomingMessage; text: () => string; received: () => number; ended: Promise<void> }>((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port, path: '/api/logs/live', headers: { cookie } }, (response) => {
          const chunks: Buffer[] = [];
          let received = 0;
          response.on('data', (chunk: Buffer) => {
            received += chunk.length;
            if (chunks.length < 100) chunks.push(chunk);
          });
          const ended = new Promise<void>((done) => response.on('end', done));
          resolve({ response, text: () => Buffer.concat(chunks).toString('utf8'), received: () => received, ended });
        })
        .on('error', reject);
    });
  return { ...instance, openLog };
}

describe('live log', () => {
  it('ends for a session that is no longer valid: a removed user, one signed out everywhere', async () => {
    const { call, cookie, users, logs, signedIn, openLog } = await listening();
    logs.push('manager', 'retained line');
    const mia = await signedIn('mia', 'moderator');
    const theirs = await openLog(mia);
    const mine = await openLog(cookie);
    expect(theirs.response.statusCode).toBe(200);
    await vi.waitFor(() => expect(theirs.text()).toContain('retained line'));

    users.remove('mia', 'boss');
    logs.push('manager', 'after the removal');
    await theirs.ended;
    expect(theirs.text()).not.toContain('after the removal');
    await vi.waitFor(() => expect(mine.text()).toContain('after the removal'));

    expect((await call('DELETE', '/api/session/all', undefined, cookie)).status).toBe(200);
    logs.push('manager', 'after signing out');
    await mine.ended;
    expect(mine.text()).not.toContain('after signing out');
  });

  it('ends for a client that falls far behind, instead of buffering for it without end', async () => {
    const { cookie, logs, openLog } = await listening();
    const slow = await openLog(cookie);
    slow.response.pause();
    const line = 'x'.repeat(1024 * 1024);
    const lines = 64;
    for (let count = 0; count < lines; count++) logs.push('server', line);
    slow.response.resume();
    await slow.ended;
    expect(slow.received()).toBeLessThan(lines * line.length);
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
