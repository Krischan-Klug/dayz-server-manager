// What stops and starts the game: the real controller and coordinator on an in-memory runner.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ConfigPackage } from '../shared/types.js';
import { BUSY, liveSetUp } from './testing.js';

describe('server actions', () => {
  it('starts, restarts and stops the game for whoever asks, each as one operation that shows in the status', async () => {
    const { call, cookie, runner, events, run, status, idle, holdUpdates, signedIn, backupList } = await liveSetUp();
    expect((await call('POST', '/api/server/explode', undefined, cookie)).status).toBe(400);
    expect(await status()).toMatchObject({ state: 'stopped', busy: false, installed: true, runnerConnected: true });

    const release = holdUpdates();
    expect((await call('POST', '/api/server/start', undefined, cookie)).status).toBe(202);
    expect(await status()).toMatchObject({ state: 'updating', busy: true, operation: 'Updating game' });
    expect(await call('POST', '/api/server/stop', undefined, cookie)).toMatchObject(BUSY);
    release();
    expect(await idle()).toMatchObject({ state: 'starting', startedAt: expect.any(String), lastError: null });
    expect(runner.game).toBeDefined();

    const admin = await signedIn('ann', 'admin');
    expect(await run('/api/server/restart', undefined, admin)).toMatchObject({ state: 'starting' });
    expect(runner.signals).toEqual(['SIGTERM']);
    expect(runner.starts).toHaveLength(2);
    // A restart by hand takes no backup, whatever the settings say about planned restarts.
    expect(await backupList()).toEqual([]);

    expect(await run('/api/server/stop')).toMatchObject({ state: 'stopped', startedAt: null });
    expect(runner.game).toBeUndefined();
    expect(events).toEqual(['started: Server started (by boss)', 'restarted: Restarted: manual restart (by ann)', 'stopped: Server stopped (by boss)']);
    // The history a browser reads says the same, newest first.
    expect((await call('GET', '/api/events?limit=2', undefined, cookie)).body).toEqual([
      { at: expect.any(String), type: 'stopped', text: 'Server stopped', by: 'boss' },
      { at: expect.any(String), type: 'restarted', text: 'Restarted: manual restart', by: 'ann' },
    ]);
  });

  it('plans and cancels a restart by hand, only for a game that runs; an operation by hand drops the plan', async () => {
    const { call, cookie, events, run, status, start } = await liveSetUp();
    expect(await call('POST', '/api/restart/plan', { minutes: 5 }, cookie)).toMatchObject({ status: 409, body: { error: 'The server is not running' } });
    await start();
    expect((await call('POST', '/api/restart/plan', { minutes: 0 }, cookie)).status).toBe(400);

    expect(await call('POST', '/api/restart/plan', { minutes: 5 }, cookie)).toMatchObject({ status: 200, body: { restart: { reasons: [{ kind: 'manual' }] } } });
    expect((await status()).restart).toEqual({ at: expect.any(String), reasons: [{ kind: 'manual' }] });
    expect((await call('DELETE', '/api/restart/plan', undefined, cookie)).status).toBe(200);
    expect((await status()).restart).toBeNull();
    expect(await call('DELETE', '/api/restart/plan', undefined, cookie)).toMatchObject({ status: 409, body: { error: 'No restart is planned' } });

    await call('POST', '/api/restart/plan', { minutes: 5 }, cookie);
    expect((await run('/api/server/restart')).restart).toBeNull();
    expect(events).toEqual(
      ['changed: Restart planned in 5 minutes', 'changed: Planned restart cancelled', 'changed: Restart planned in 5 minutes', 'restarted: Restarted: manual restart'].map(
        (event) => `${event} (by boss)`,
      ),
    );
  });

  it('leaves a planned restart as it was when a request by hand is refused by its route, whatever refuses it; only one that begins drops the plan', async () => {
    const { call, cookie, dir, serverDir, store, runner, events, run, start, status, backupList } = await liveSetUp();
    await start();
    // What the refusals need: a backup without the access lists, a file that is no backup, a config package.
    fs.rmSync(path.join(serverDir, 'ban.txt'));
    await run('/api/backups');
    const [backup] = await backupList();
    expect(backup!.manifest!.parts).toEqual(['world', 'profiles']);
    const invalid = '2020-01-01_00-00-00_manual.tar.gz';
    fs.writeFileSync(path.join(dir, 'backups', invalid), 'not an archive');
    const { name: exported } = (await call('POST', '/api/packages', { label: 'export' }, cookie)).body as ConfigPackage;

    await call('POST', '/api/restart/plan', { minutes: 5 }, cookie);
    const { restart: plan } = await status();
    expect(plan).toMatchObject({ reasons: [{ kind: 'manual' }] });
    events.length = 0;
    const refused = async (url: string, payload: object | undefined, status: number, error?: string) => {
      const answer = await call('POST', url, payload, cookie);
      expect(answer, url).toMatchObject({ status, body: { error: error === undefined ? expect.any(String) : expect.stringContaining(error) } });
    };
    const restore = `/api/backups/${backup!.name}/restore`;
    const importStaged = '/api/packages/staged/import';

    await refused('/api/server/explode', undefined, 400);
    await refused('/api/world/wipe', { scope: 'everything' }, 400);
    await refused('/api/backups/2019-01-01_00-00-00_manual.tar.gz/restore', { parts: ['world'] }, 404, 'Backup not found');
    await refused(`/api/backups/${invalid}/restore`, { parts: ['world'] }, 400, 'This backup is invalid');
    await refused(restore, undefined, 400);
    await refused(restore, { parts: [] }, 400);
    await refused(restore, { parts: ['access'] }, 400, 'The backup does not contain: access');
    const { content } = store.load();
    store.saveContent({ ...content, mission: 'dayzOffline.enoch' });
    await refused(restore, { parts: ['world'] }, 409, 'The world is from the map chernarusplus');
    store.saveContent(content);
    await refused(importStaged, { files: [], keepWorld: false }, 409, 'No package is staged');
    expect((await call('POST', `/api/packages/${exported}/stage`, undefined, cookie)).status).toBe(200);
    await refused(importStaged, undefined, 400);
    await refused(importStaged, { files: ['profiles/Mod/other.json'], keepWorld: false }, 400, 'not a change of this package');

    // Nothing of all that touched the plan, the game or the history.
    expect((await status()).restart).toEqual(plan);
    expect(runner.signals).toEqual(['SIGTERM']);
    expect(events).toEqual([]);

    // The import that begins drops it.
    expect((await run(importStaged, { files: [], keepWorld: false })).restart).toBeNull();
    expect(events).toEqual(['imported: Config package "export" from Test Server imported (by boss)']);
  });

  it('refuses a start or stop that would change nothing, before the plan is dropped', async () => {
    const { call, cookie, controller, maintenance, runner, events, start } = await liveSetUp();
    const post = async (url: string, payload?: object) => {
      const { status, body } = await call('POST', url, payload, cookie);
      return { status, body };
    };
    expect(await post('/api/server/stop')).toEqual({ status: 409, body: { error: 'The server is not running' } });
    await start();
    expect(runner.starts).toHaveLength(1);

    // The plan answers with what was planned, and is recorded.
    const planned = await post('/api/restart/plan', { minutes: 5 });
    expect(planned).toEqual({ status: 200, body: { restart: { at: expect.any(String), reasons: [{ kind: 'manual' }] } } });
    expect(events).toEqual(['changed: Restart planned in 5 minutes (by boss)']);

    expect(await post('/api/server/start')).toEqual({ status: 409, body: { error: 'The server is already running' } });
    expect(maintenance.status().restart).toEqual((planned.body as { restart: unknown }).restart);
    expect(runner.starts).toHaveLength(1);

    expect(await post('/api/server/stop')).toMatchObject({ status: 202 });
    await vi.waitFor(() => expect(controller.state).toBe('stopped'));
    expect(maintenance.status().restart).toBeNull();
  });

  it('answers a check for updates at once, while SteamCMD is busy, and the check finishes on its own', async () => {
    const { call, cookie, maintenance, holdBuildCheck } = await liveSetUp();
    const release = holdBuildCheck('101');
    expect(await call('POST', '/api/updates/check', undefined, cookie)).toMatchObject({ status: 200, body: { checking: true, checkedAt: null } });
    release();
    await vi.waitFor(() => expect(maintenance.updates()).toMatchObject({ checking: false, game: { latest: '101', available: true } }));
  });
});
