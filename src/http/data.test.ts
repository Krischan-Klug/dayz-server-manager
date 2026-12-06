// Backups, wipes and config packages, mostly around the real controller and coordinator on an
// in-memory runner (`liveSetUp`).
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ConfigPackage, ConfigState } from '../shared/types.js';
import { entriesOf } from '../testing.js';
import { BUSY, liveSetUp, setUp } from './testing.js';

describe('world backups', () => {
  it('takes a manual backup around a stop of the running game, and lists, downloads and deletes it', async () => {
    const { call, cookie, dir, runner, events, run, start, backupList } = await liveSetUp();
    await start();
    expect(await run('/api/backups')).toMatchObject({ state: 'starting', lastError: null });
    expect(runner.signals).toEqual(['SIGTERM']);
    expect(runner.starts).toHaveLength(2);

    const [backup, ...others] = await backupList();
    expect(others).toEqual([]);
    expect(backup!.manifest).toMatchObject({ reason: 'manual', cleanStop: true, instance: 'Test Server', parts: ['world', 'profiles', 'access'] });
    const { name } = backup!;
    expect(events).toEqual([`backup: Backup created: ${name} (by boss)`]);

    const file = path.join(dir, 'backups', name);
    const downloaded = await call('GET', `/api/backups/${name}/download`, undefined, cookie);
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers).toMatchObject({ 'content-type': 'application/gzip', 'content-disposition': `attachment; filename="${name}"` });
    expect(downloaded.raw.equals(fs.readFileSync(file))).toBe(true);
    expect(await entriesOf(file)).toEqual(expect.arrayContaining(['world/storage_1/players.db', 'profiles/Mod/config.json', 'access/ban.txt']));

    // A stopped game stays stopped.
    await run('/api/server/stop');
    expect(await run('/api/backups')).toMatchObject({ state: 'stopped', lastError: null });
    expect(runner.starts).toHaveLength(2);
    expect(await backupList()).toHaveLength(2);

    events.length = 0;
    expect((await call('DELETE', `/api/backups/${name}`, undefined, cookie)).status).toBe(200);
    expect(fs.existsSync(file)).toBe(false);
    expect(events).toEqual([`changed: Backup deleted: ${name} (by boss)`]);
    expect((await call('DELETE', `/api/backups/${name}`, undefined, cookie)).status).toBe(404);
    expect((await call('GET', `/api/backups/${name}/download`, undefined, cookie)).status).toBe(404);
    // Only archives of the backup folder, whatever the name says.
    expect((await call('DELETE', '/api/backups/..%2Fsecrets.json', undefined, cookie)).status).toBe(404);
    expect(fs.existsSync(path.join(dir, 'secrets.json'))).toBe(true);
    expect(events).toHaveLength(1);
  });

  it('takes the backup of a planned restart while the game is stopped for it; a backup that fails is recorded and the restart goes on', async () => {
    const { call, cookie, dir, store, runner, events, start, status, planDue, backupList } = await liveSetUp();
    await start();
    /** Plans a restart by hand and lets the coordinator carry it out. */
    const restartAsPlanned = async () => {
      expect((await call('POST', '/api/restart/plan', { minutes: 1 }, cookie)).status).toBe(200);
      events.length = 0;
      await planDue(1);
      expect(await status()).toMatchObject({ state: 'starting', busy: false, restart: null, lastError: null });
    };

    await restartAsPlanned();
    const [backup, ...others] = await backupList();
    expect(others).toEqual([]);
    expect(backup!.manifest).toMatchObject({ reason: 'restart', cleanStop: true, parts: ['world', 'profiles', 'access'] });
    // The coordinator carries the plan out: neither event names the user who planned it.
    expect(events).toEqual([`backup: Backup created: ${backup!.name}`, 'restarted: Restarted: manual restart']);
    expect(runner.signals).toEqual(['SIGTERM']);
    expect(runner.starts).toHaveLength(2);

    // A file where the backups go: no archive can be written.
    fs.rmSync(path.join(dir, 'backups'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'backups'), 'in the way');
    await restartAsPlanned();
    expect(events).toEqual([expect.stringMatching(/^backup-failed: Backup before the restart failed: .+$/), 'restarted: Restarted: manual restart']);
    expect(runner.starts).toHaveLength(3);
    expect(runner.game).toBeDefined();

    // Without "Back up on every planned restart", none is tried.
    const { instance } = store.load();
    store.saveInstance({ ...instance, backup: { ...instance.backup, onRestart: false } });
    await restartAsPlanned();
    expect(events).toEqual(['restarted: Restarted: manual restart']);
    expect(runner.starts).toHaveLength(4);
  });

  it('refuses every operation while another one runs, and none of them leaves a trace', async () => {
    const { call, cookie, runner, events, start, idle, status, holdUpdates, backupList, packageList, text, world } = await liveSetUp();
    await start();
    const created = (await call('POST', '/api/packages', { label: 'export' }, cookie)).body as ConfigPackage;
    expect((await call('POST', `/api/packages/${created.name}/stage`, undefined, cookie)).status).toBe(200);
    events.length = 0;

    // The backup is taken, and the start after it waits for Steam.
    const release = holdUpdates();
    expect((await call('POST', '/api/backups', undefined, cookie)).status).toBe(202);
    const [backup] = await vi.waitFor(
      async () => {
        const list = await backupList();
        expect(list).toHaveLength(1);
        return list;
      },
      { timeout: 20_000 },
    );
    await vi.waitFor(async () => expect(await status()).toMatchObject({ busy: true, state: 'updating' }));

    for (const [url, payload] of [
      ['/api/server/start'],
      ['/api/server/stop'],
      ['/api/server/restart'],
      ['/api/backups'],
      [`/api/backups/${backup!.name}/restore`, { parts: ['world'] }],
      ['/api/world/wipe', { scope: 'all' }],
      ['/api/packages/staged/import', { files: [], keepWorld: false }],
    ] as const) {
      expect(await call('POST', url, payload, cookie), url).toMatchObject(BUSY);
    }
    release();
    expect(await idle()).toMatchObject({ state: 'starting', lastError: null });

    expect(runner.signals).toEqual(['SIGTERM']);
    expect(runner.starts).toHaveLength(2);
    expect(events).toEqual([`backup: Backup created: ${backup!.name} (by boss)`]);
    expect(await backupList()).toHaveLength(1);
    expect(await packageList()).toHaveLength(1);
    expect(text(`${world}/players.db`)).toBe('players v1');
    // The refused import did not take hold of the staged package.
    expect((await call('GET', '/api/packages/staged', undefined, cookie)).body).toMatchObject({ preview: { manifest: { label: 'export' } } });
    expect((await call('DELETE', '/api/packages/staged', undefined, cookie)).status).toBe(200);
  });

  it('makes and deletes no archive while an operation runs, which may use it or have the mission set aside', async () => {
    const { call, cookie, server, dir, events } = await setUp();
    const created = (await call('POST', '/api/packages', { label: 'export' }, cookie)).body as ConfigPackage;
    const backup = '2026-01-01_00-00-00.tar.gz';
    fs.mkdirSync(path.join(dir, 'backups'));
    fs.writeFileSync(path.join(dir, 'backups', backup), '');
    events.length = 0;

    server.busy = true;
    const busy = { status: 409, body: { error: 'Another operation is in progress; try again once it is done' } };
    expect(await call('POST', '/api/packages', { label: 'export' }, cookie)).toMatchObject(busy);
    expect(await call('DELETE', `/api/packages/${created.name}`, undefined, cookie)).toMatchObject(busy);
    expect(await call('DELETE', `/api/backups/${backup}`, undefined, cookie)).toMatchObject(busy);
    expect(fs.readdirSync(path.join(dir, 'packages'))).toEqual([created.name]);
    expect(fs.existsSync(path.join(dir, 'backups', backup))).toBe(true);
    expect(events).toEqual([]);

    server.busy = false;
    expect((await call('DELETE', `/api/packages/${created.name}`, undefined, cookie)).status).toBe(200);
    expect((await call('DELETE', `/api/backups/${backup}`, undefined, cookie)).status).toBe(200);
  });

  it('reports a backup or a wipe that fails before anything changed, as an event and in the status, and starts the game again', async () => {
    const { dir, serverDir, runner, events, run, start, backupList, text, world, mission, signedIn } = await liveSetUp();
    await start();
    const content = ['mpmissions', 'profiles', 'ban.txt'];
    const kept = path.join(dir, 'kept');
    fs.mkdirSync(kept);
    for (const entry of content) fs.renameSync(path.join(serverDir, entry), path.join(kept, entry));
    // Nothing to back up is an answer to whoever asked, not a failed backup.
    expect(await run('/api/backups')).toMatchObject({ state: 'starting', lastError: 'Nothing to back up yet' });
    expect(events).toEqual([]);
    expect(await backupList()).toEqual([]);

    for (const entry of content) fs.renameSync(path.join(kept, entry), path.join(serverDir, entry));
    // A file where the backups go: no archive can be written.
    fs.rmSync(path.join(dir, 'backups'), { recursive: true, force: true });
    fs.writeFileSync(path.join(dir, 'backups'), 'in the way');
    expect(await run('/api/backups')).toMatchObject({ state: 'starting', lastError: expect.any(String) });
    expect(events).toEqual([expect.stringMatching(/^backup-failed: Backup failed: .+ \(by boss\)$/)]);

    // Without its safety backup, a wipe deletes nothing.
    const admin = await signedIn('ann', 'admin');
    expect(await run('/api/world/wipe', { scope: 'all' }, admin)).toMatchObject({ state: 'starting', lastError: expect.any(String) });
    expect(events.slice(1)).toEqual([expect.stringMatching(/^operation-failed: Wipe failed: .+ \(by ann\)$/)]);
    expect(text(`${world}/players.db`)).toBe('players v1');
    expect(text(`${mission}/init.c`)).toBe('init v1');
    // Stopped three times, and running again each time.
    expect(runner.signals).toEqual(['SIGTERM', 'SIGTERM', 'SIGTERM']);
    expect(runner.starts).toHaveLength(4);
    expect(runner.game).toBeDefined();
  });

  it('restores the chosen parts of a backup after saving the current state, and refuses a restore that cannot work before it stops the game', async () => {
    const { call, cookie, store, runner, events, run, start, backupList, put, text, world } = await liveSetUp();
    await start();
    await run('/api/backups');
    const { name } = (await backupList())[0]!;
    put(`${world}/players.db`, 'players v2');
    put('profiles/Mod/config.json', 'mod v2');
    put('ban.txt', 'bans v2');
    events.length = 0;

    const restore = (backup: string, body?: object) => call('POST', `/api/backups/${backup}/restore`, body, cookie);
    expect(await restore('2020-01-01_00-00-00.tar.gz', { parts: ['world'] })).toMatchObject({ status: 404, body: { error: 'Backup not found' } });
    expect((await restore(name)).status).toBe(400);
    expect((await restore(name, { parts: [] })).status).toBe(400);
    expect((await restore(name, { parts: ['mission'] })).status).toBe(400);
    const { content } = store.load();
    store.saveContent({ ...content, mission: 'dayzOffline.enoch' });
    expect(await restore(name, { parts: ['world'] })).toMatchObject({ status: 409, body: { error: expect.stringContaining('The world is from the map chernarusplus') } });
    store.saveContent(content);
    // Only the backup at the beginning stopped the game.
    expect(runner.signals).toEqual(['SIGTERM']);
    expect(events).toEqual([]);

    // One part: the others stay as they are.
    expect(await run(`/api/backups/${name}/restore`, { parts: ['world'] })).toMatchObject({ state: 'starting', lastError: null });
    expect(text(`${world}/players.db`)).toBe('players v1');
    expect(text('profiles/Mod/config.json')).toBe('mod v2');
    expect(text('ban.txt')).toBe('bans v2');
    const [safety, manual, ...others] = await backupList();
    expect(others).toEqual([]);
    expect([safety!.manifest!.reason, manual!.name]).toEqual(['before-restore', name]);
    expect(events).toEqual([`restored: Backup restored: ${name} (world). The previous state is saved as ${safety!.name}. (by boss)`]);

    // The whole backup.
    await run(`/api/backups/${name}/restore`, { parts: ['world', 'profiles', 'access'] });
    expect(text('profiles/Mod/config.json')).toBe('mod v1');
    expect(text('ban.txt')).toBe('bans v1');
    expect((await backupList()).map((backup) => backup.manifest!.reason).sort()).toEqual(['before-restore', 'before-restore', 'manual']);
    expect(runner.starts).toHaveLength(4);
    expect(runner.game).toBeDefined();
  });

  it('starts the game again after a restore that failed before it changed anything, and leaves it stopped after one that failed halfway', async () => {
    const { cookie, call, dir, serverDir, runner, events, run, start, backupList, put, text, world } = await liveSetUp();
    put('battleye/bans.txt', 'be bans v1');
    put(`${world}/data/big.bin`, randomBytes(400_000));
    await start();
    await run('/api/backups');
    await run('/api/backups');
    const [damaged, whole] = (await backupList()).map((backup) => backup.name);
    put(`${world}/players.db`, 'players v2');
    events.length = 0;

    // Damaged after the manifest: the check passes, unpacking fails.
    const file = path.join(dir, 'backups', damaged!);
    fs.truncateSync(file, Math.floor(fs.statSync(file).size * 0.6));
    const early = await run(`/api/backups/${damaged}/restore`, { parts: ['world'] });
    expect(early).toMatchObject({ state: 'starting', lastError: expect.stringMatching(/^Restore failed: .+ The previous state is saved as .+before-restore/) });
    expect(events).toEqual([`operation-failed: ${early.lastError} (by boss)`]);
    expect(text(`${world}/players.db`)).toBe('players v2');
    expect(runner.game).toBeDefined();

    // battleye/ is now a file: the last access list cannot be put in place.
    fs.rmSync(path.join(serverDir, 'battleye'), { recursive: true });
    put('battleye', 'in the way');
    const starts = runner.starts.length;
    const halfway = await run(`/api/backups/${whole}/restore`, { parts: ['world', 'access'] });
    expect(halfway).toMatchObject({ state: 'stopped', startedAt: null, lastError: expect.stringMatching(/^Restore failed: /) });
    expect(events.slice(1)).toEqual([`operation-failed: ${halfway.lastError} (by boss)`]);
    // Everything is put back, and nobody starts a game on a server folder in that state.
    expect(text(`${world}/players.db`)).toBe('players v2');
    expect(runner.starts).toHaveLength(starts);
    expect(runner.game).toBeUndefined();
    expect((await call('GET', '/api/status', undefined, cookie)).body).toMatchObject({ busy: false, operation: null });
  });

  it('wipes what was asked for after a safety backup, and starts the game again', async () => {
    const { call, runner, events, run, start, backupList, exists, text, world, mission, signedIn } = await liveSetUp();
    await start();
    const admin = await signedIn('ann', 'admin');
    expect((await call('POST', '/api/world/wipe', { scope: 'everything' }, admin)).status).toBe(400);
    expect((await call('POST', '/api/world/wipe', undefined, admin)).status).toBe(400);
    expect(runner.signals).toEqual([]);

    expect(await run('/api/world/wipe', { scope: 'players' }, admin)).toMatchObject({ state: 'starting', lastError: null });
    expect(exists(`${world}/players.db`)).toBe(false);
    expect(text(`${world}/data/events.bin`)).toBe('world v1');
    const [safety, ...others] = await backupList();
    expect(others).toEqual([]);
    expect(safety!.manifest).toMatchObject({ reason: 'before-wipe', parts: ['world', 'profiles', 'access'] });
    expect(events).toEqual([`wiped: Wiped: players, world kept. The previous state is saved as ${safety!.name}. (by ann)`]);

    await run('/api/world/wipe', { scope: 'all' }, admin);
    expect(exists(world)).toBe(false);
    expect(text(`${mission}/init.c`)).toBe('init v1');
    expect(text('profiles/Mod/config.json')).toBe('mod v1');
    expect(runner.signals).toEqual(['SIGTERM', 'SIGTERM']);
    expect(runner.starts).toHaveLength(3);
  });

  it('takes an uploaded backup over while the game runs, and refuses what is not a backup', async () => {
    const { call, cookie, runner, events, run, start, backupList } = await liveSetUp();
    await start();
    await run('/api/backups');
    const { name } = (await backupList())[0]!;
    const archive = (await call('GET', `/api/backups/${name}/download`, undefined, cookie)).raw;
    await call('DELETE', `/api/backups/${name}`, undefined, cookie);
    events.length = 0;

    expect(await call('POST', '/api/backups/upload', { not: 'an archive' }, cookie)).toMatchObject({ status: 400, body: { error: 'Expected a .tar.gz file' } });
    expect(await call('POST', '/api/backups/upload', Buffer.from('not gzip'), cookie)).toMatchObject({
      status: 400,
      body: { error: expect.stringMatching(/^Not a valid backup: /) },
    });
    expect(await backupList()).toEqual([]);

    const uploaded = await call('POST', '/api/backups/upload', archive, cookie);
    expect(uploaded).toMatchObject({ status: 200, body: { name: expect.stringMatching(/_upload\.tar\.gz$/), manifest: { reason: 'upload', instance: 'Test Server' } } });
    expect(await backupList()).toEqual([uploaded.body]);
    expect(events).toEqual([`changed: Backup uploaded: ${uploaded.body.name} (by boss)`]);
    // Only the backup at the beginning stopped the game.
    expect(runner.signals).toEqual(['SIGTERM']);
  });

  it('keeps moderators out of every backup, wipe and config package route', async () => {
    const { call, runner, events, start, signedIn, backupList, packageList } = await liveSetUp();
    await start();
    const moderator = await signedIn('mona', 'moderator');
    // A body the route would accept, so only the role stands in the way.
    const body = { scope: 'all', parts: ['world'], files: [], keepWorld: false };
    for (const [method, url] of [
      ['GET', '/api/backups'],
      ['POST', '/api/backups'],
      ['POST', '/api/backups/upload'],
      ['GET', '/api/backups/x.tar.gz/download'],
      ['POST', '/api/backups/x.tar.gz/restore'],
      ['DELETE', '/api/backups/x.tar.gz'],
      ['POST', '/api/world/wipe'],
      ['GET', '/api/packages'],
      ['POST', '/api/packages'],
      ['GET', '/api/packages/x.tar.gz/download'],
      ['DELETE', '/api/packages/x.tar.gz'],
      ['GET', '/api/packages/staged'],
      ['POST', '/api/packages/staged'],
      ['POST', '/api/packages/x.tar.gz/stage'],
      ['GET', '/api/packages/staged/compare'],
      ['POST', '/api/packages/staged/import'],
      ['DELETE', '/api/packages/staged'],
    ] as const) {
      expect(await call(method, url, method === 'POST' ? body : undefined, moderator), `${method} ${url}`).toMatchObject({
        status: 403,
        body: { error: 'Your role does not allow this' },
      });
    }
    expect(runner.signals).toEqual([]);
    expect(events).toEqual([]);
    expect(await backupList()).toEqual([]);
    expect(await packageList()).toEqual([]);
  });
});

describe('config packages', () => {
  it('creates, lists, downloads and deletes packages without touching the game', async () => {
    const { call, cookie, dir, runner, events, start, packageList } = await liveSetUp();
    await start();
    expect((await call('POST', '/api/packages', { label: 'x'.repeat(41) }, cookie)).status).toBe(400);
    const created = await call('POST', '/api/packages', { label: 'Export' }, cookie);
    expect(created).toMatchObject({
      status: 200,
      body: { name: expect.stringMatching(/_export\.tar\.gz$/), manifest: { label: 'Export', automatic: false, managerVersion: '1.2.3', instance: 'Test Server' } },
    });
    const { name } = created.body as ConfigPackage;
    // A name is trimmed: blanks around it are no part of it.
    const trimmed = (await call('POST', '/api/packages', { label: '  Before wipe ' }, cookie)).body as ConfigPackage;
    expect(trimmed.manifest?.label).toBe('Before wipe');
    const unnamed = (await call('POST', '/api/packages', undefined, cookie)).body as ConfigPackage;
    expect(unnamed.manifest).toMatchObject({ label: '', automatic: false });
    expect((await packageList()).map((item) => item.name).sort()).toEqual([name, trimmed.name, unnamed.name].sort());

    const file = path.join(dir, 'packages', name);
    const downloaded = await call('GET', `/api/packages/${name}/download`, undefined, cookie);
    expect(downloaded.headers).toMatchObject({ 'content-type': 'application/gzip', 'content-disposition': `attachment; filename="${name}"` });
    expect(downloaded.raw.equals(fs.readFileSync(file))).toBe(true);
    expect((await entriesOf(file)).slice(0, 2)).toEqual(['manifest.json', 'content.yaml']);

    expect((await call('DELETE', `/api/packages/${name}`, undefined, cookie)).status).toBe(200);
    expect(fs.existsSync(file)).toBe(false);
    expect((await call('DELETE', `/api/packages/${name}`, undefined, cookie)).status).toBe(404);
    expect((await call('GET', `/api/packages/${name}/download`, undefined, cookie)).status).toBe(404);
    expect(events).toEqual(
      [`Config package created: ${name}`, `Config package created: ${trimmed.name}`, `Config package created: ${unnamed.name}`, `Config package deleted: ${name}`].map((text) => `changed: ${text} (by boss)`),
    );
    expect(runner.signals).toEqual([]);
  });

  it('stages a package from the history or an upload, shows what it would change, and discards it', async () => {
    const { call, cookie, events, put, text, mission } = await liveSetUp();
    const staged = async () => (await call('GET', '/api/packages/staged', undefined, cookie)).body as { preview: unknown };
    const compare = () => call('GET', `/api/packages/staged/compare?path=${mission}/init.c`, undefined, cookie);
    const { name } = (await call('POST', '/api/packages', { label: 'export' }, cookie)).body as ConfigPackage;
    put(`${mission}/init.c`, 'init v2');
    put(`${mission}/new.xml`, 'only here');
    events.length = 0;

    expect(await staged()).toEqual({ preview: null });
    expect(await compare()).toMatchObject({ status: 409, body: { error: 'No package is staged' } });
    expect((await call('POST', '/api/packages/2020-01-01_00-00-00.tar.gz/stage', undefined, cookie)).status).toBe(404);

    const fromHistory = await call('POST', `/api/packages/${name}/stage`, undefined, cookie);
    expect(fromHistory).toMatchObject({
      status: 200,
      body: {
        preview: {
          manifest: { label: 'export' },
          mission: null,
          files: [
            { path: `${mission}/init.c`, kind: 'changed' },
            { path: `${mission}/new.xml`, kind: 'removed' },
          ],
        },
      },
    });
    expect(await staged()).toEqual(fromHistory.body);
    expect((await compare()).body).toEqual({ current: 'init v2', package: 'init v1' });
    expect((await call('GET', '/api/packages/staged/compare', undefined, cookie)).status).toBe(400);
    expect((await call('DELETE', '/api/packages/staged', undefined, cookie)).status).toBe(200);
    expect(await staged()).toEqual({ preview: null });

    const archive = (await call('GET', `/api/packages/${name}/download`, undefined, cookie)).raw;
    expect((await call('POST', '/api/packages/staged', archive, cookie)).body).toEqual(fromHistory.body);
    // A body that is no archive is refused before it replaces anything; an archive that is no package leaves nothing staged.
    expect(await call('POST', '/api/packages/staged', { not: 'an archive' }, cookie)).toMatchObject({ status: 400, body: { error: 'Expected a .tar.gz file' } });
    expect(await staged()).toEqual(fromHistory.body);
    expect(await call('POST', '/api/packages/staged', Buffer.from('not gzip'), cookie)).toMatchObject({
      status: 400,
      body: { error: expect.stringMatching(/^Not a valid config package: /) },
    });
    expect(await staged()).toEqual({ preview: null });

    // Looking changes nothing.
    expect(text(`${mission}/init.c`)).toBe('init v2');
    expect(events).toEqual([]);
  });

  it('imports the staged package around a stop of the running game, after saving the current configuration', async () => {
    const { call, cookie, runner, events, run, start, packageList, put, text, exists, mission, world } = await liveSetUp();
    await start();
    const { name } = (await call('POST', '/api/packages', { label: 'export' }, cookie)).body as ConfigPackage;
    put(`${mission}/init.c`, 'init v2');
    put(`${mission}/new.xml`, 'only here');
    put('profiles/Mod/config.json', 'mod v2');
    put('profiles/Mod/other.json', 'only here');
    const importStaged = (body?: object) => call('POST', '/api/packages/staged/import', body, cookie);
    events.length = 0;

    expect(await importStaged({ files: [], keepWorld: false })).toMatchObject({ status: 409, body: { error: 'No package is staged' } });
    await call('POST', `/api/packages/${name}/stage`, undefined, cookie);
    expect((await importStaged()).status).toBe(400);
    expect((await importStaged({ files: [] })).status).toBe(400);
    expect(await importStaged({ files: ['profiles/Mod/other.json'], keepWorld: false })).toMatchObject({
      status: 400,
      body: { error: 'profiles/Mod/other.json: not a change of this package' },
    });
    expect(runner.signals).toEqual([]);
    // A refused import keeps the package staged and open to the next request.
    const changes = [
      { path: `${mission}/init.c`, kind: 'changed' },
      { path: `${mission}/new.xml`, kind: 'removed' },
      { path: 'profiles/Mod/config.json', kind: 'changed' },
    ];
    expect((await call('GET', '/api/packages/staged', undefined, cookie)).body).toMatchObject({ preview: { files: changes } });

    const everything = { files: changes.map((change) => change.path), keepWorld: false };
    expect(await run('/api/packages/staged/import', everything)).toMatchObject({ state: 'starting', lastError: null });
    expect(runner.signals).toEqual(['SIGTERM']);
    expect(runner.starts).toHaveLength(2);
    expect(text(`${mission}/init.c`)).toBe('init v1');
    expect(exists(`${mission}/new.xml`)).toBe(false);
    expect(text('profiles/Mod/config.json')).toBe('mod v1');
    expect(text('profiles/Mod/other.json')).toBe('only here');
    expect(text(`${world}/players.db`)).toBe('players v1');
    expect((await packageList()).map((item) => `${item.manifest!.label} ${item.manifest!.automatic}`).sort()).toEqual(['before-import true', 'export false']);
    expect(events).toEqual(['imported: Config package "export" from Test Server imported (by boss)']);
    expect((await call('GET', '/api/packages/staged', undefined, cookie)).body).toEqual({ preview: null });
    expect(await importStaged({ files: [], keepWorld: false })).toMatchObject({ status: 409 });
  });

  it('imports over a content.yaml that is broken on disk, and over whatever a config page has open', async () => {
    const { call, cookie, dir, events, run, packageList } = await liveSetUp();
    const config = () => call('GET', '/api/config', undefined, cookie);
    const exported = (await config()).body as ConfigState;
    const { name } = (await call('POST', '/api/packages', { label: 'export' }, cookie)).body as ConfigPackage;
    // The content moves on, and a config page loads it.
    const changed = { ...exported.content, settings: { ...exported.content.settings, disableVoN: 1 } };
    const open = (await call('PUT', '/api/config/content', { revision: exported.revisions.content, content: changed }, cookie)).body as ConfigState;
    fs.writeFileSync(path.join(dir, 'content/content.yaml'), 'mission: [broken');
    expect((await config()).status).toBe(422);
    events.length = 0;

    // The preview compares with what the manager runs with: the last valid version.
    const staged = await call('POST', `/api/packages/${name}/stage`, undefined, cookie);
    expect(staged).toMatchObject({ status: 200, body: { preview: { mission: null, settings: [{ key: 'disableVoN', from: 1, to: exported.content.settings.disableVoN }] } } });
    expect((await call('GET', '/api/packages/staged', undefined, cookie)).body).toEqual(staged.body);

    expect(await run('/api/packages/staged/import', { files: [], keepWorld: false })).toMatchObject({ state: 'stopped', lastError: null });
    expect(events).toEqual(['imported: Config package "export" from Test Server imported (by boss)']);
    // The file is whole again and holds the package's content; the page that was open saves over nothing.
    const repaired = await config();
    expect(repaired).toMatchObject({ status: 200, body: { content: exported.content } });
    expect(await call('PUT', '/api/config/content', { revision: open.revisions.content, content: changed }, cookie)).toMatchObject({ status: 409, body: { stale: true } });
    expect((await config()).body).toEqual(repaired.body);
    // What the import saved first is the version the manager ran with, a package that can be imported again.
    const before = (await packageList()).find((item) => item.manifest!.automatic)!;
    expect((await call('POST', `/api/packages/${before.name}/stage`, undefined, cookie)).body).toMatchObject({
      preview: { settings: [{ key: 'disableVoN', from: exported.content.settings.disableVoN, to: 1 }] },
    });
  });

  it('records an import that failed while it changed the server, and leaves the game stopped', async () => {
    const { call, cookie, serverDir, runner, events, run, start, put, mission } = await liveSetUp();
    await start();
    const { name } = (await call('POST', '/api/packages', { label: 'export' }, cookie)).body as ConfigPackage;
    // A folder where the package has a file: the file cannot be put in place.
    fs.rmSync(path.join(serverDir, mission, 'init.c'));
    put(`${mission}/init.c/inner.c`, 'in the way');
    await call('POST', `/api/packages/${name}/stage`, undefined, cookie);
    events.length = 0;

    const failed = await run('/api/packages/staged/import', { files: [`${mission}/init.c`], keepWorld: false });
    expect(failed).toMatchObject({ state: 'stopped', startedAt: null, lastError: expect.any(String) });
    expect(events).toEqual([`operation-failed: Config package import failed: ${failed.lastError} (by boss)`]);
    expect(runner.starts).toHaveLength(1);
    expect(runner.game).toBeUndefined();
    // Once the import is over, the staged package can be discarded or tried again.
    expect((await call('DELETE', '/api/packages/staged', undefined, cookie)).status).toBe(200);
  });
});
