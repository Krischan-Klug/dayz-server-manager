import dgram from 'node:dgram';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { actingAs, actor } from '../actor.js';
import { ConfigStore } from '../config/store.js';
import { LogBus } from '../logs.js';
import { UpdateWatcher } from '../maintenance/updates.js';
import { PlayerTracker } from '../players/tracker.js';
import { DEFAULT_CONTENT, DEFAULT_INSTANCE } from '../shared/defaults.js';
import type { ConfigCheck, Finding } from '../shared/types.js';
import type { SteamEvent } from '../steam/progress.js';
import type { UpdateRequest } from '../steam/steamcmd.js';
import { FakeRunner, tempDir } from '../testing.js';
import { ServerController, type ServerSteam, type UpdatePolicy } from './controller.js';
import { installMods, mirrorOf } from './mods.js';
import { decodePacket, encodePacket, parsePlayers, RconClient } from './rcon.js';
import type { GameExit } from './runner.js';


/**
 * A BattlEye RCon server that answers `players` in two parts and echoes everything else. Like the
 * real one it numbers commands per session from 0 and ignores a command with another number.
 * `refuse` makes it reject every login, like a game that no longer lets RCon in.
 */
function fakeRconServer(
  password: string,
  onCommand?: (command: string) => void,
): Promise<{ port: number; acks: number[]; logins: () => number; close: () => void; refuse: (value: boolean) => void }> {
  const socket = dgram.createSocket('udp4');
  const acks: number[] = [];
  let logins = 0;
  const expected = new Map<number, number>();
  let refusing = false;
  socket.on('message', (data, peer) => {
    const packet = decodePacket(data)!;
    const reply = (type: number, payload: number[] | Buffer) =>
      socket.send(encodePacket(type, Buffer.from(payload)), peer.port, peer.address);
    if (packet.type === 0) {
      logins++;
      expected.set(peer.port, 0);
      reply(0, [!refusing && packet.payload.toString() === password ? 1 : 0]);
      // Sent twice, as BattlEye does when the acknowledgement does not arrive.
      reply(2, [7, ...Buffer.from('hello')]);
      reply(2, [7, ...Buffer.from('hello')]);
    } else if (packet.type === 2) {
      acks.push(packet.payload[0]!);
    } else if (packet.payload[0] !== expected.get(peer.port)) {
      // Silence, as BattlEye does.
    } else if (expected.set(peer.port, packet.payload[0]! + 1) && packet.payload.toString('utf8', 1) === 'players') {
      reply(1, [packet.payload[0]!, 0, 2, 1, ...Buffer.from('cdef(OK) Survivor (Lobby)\n')]);
      reply(1, [packet.payload[0]!, 0, 2, 0, ...Buffer.from('0 10.0.0.5:2304 42 0123456789ab')]);
    } else {
      onCommand?.(packet.payload.toString('utf8', 1));
      reply(1, Buffer.concat([packet.payload.subarray(0, 1), Buffer.from('ok:'), packet.payload.subarray(1)]));
    }
  });
  return new Promise((resolve) =>
    socket.bind(0, '127.0.0.1', () =>
      resolve({ port: socket.address().port, acks, logins: () => logins, close: () => socket.close(), refuse: (value) => (refusing = value) }),
    ),
  );
}

describe('RconClient', () => {
  const client = new RconClient();
  afterEach(() => client.close());

  it('logs in, runs commands, joins multi-part responses and acknowledges messages once each', async () => {
    const server = await fakeRconServer('pw');
    const messages: string[] = [];
    client.onMessage = (text) => messages.push(text);
    await client.connect('127.0.0.1', server.port, 'pw');

    expect(await client.command('say -1 hi')).toBe('ok:say -1 hi');
    expect(parsePlayers(await client.command('players'))).toEqual([
      { slot: 0, ping: 42, guid: '0123456789abcdef', name: 'Survivor', lobby: true },
    ]);
    expect(messages).toEqual(['hello']);
    expect(server.acks).toEqual([7, 7]);

    // A new session, as after every server restart, starts counting again.
    await client.connect('127.0.0.1', server.port, 'pw');
    expect(await client.command('say -1 again')).toBe('ok:say -1 again');
    server.close();
  });

  it('rejects a wrong password', async () => {
    const server = await fakeRconServer('pw');
    await expect(client.connect('127.0.0.1', server.port, 'wrong')).rejects.toThrow('rejected');
    expect(client.connected).toBe(false);
    server.close();
  });
});

describe('installMods', () => {
  it('mirrors mods lowercased, installs keys and drops unconfigured mods with their keys', () => {
    const root = tempDir();
    const serverDir = path.join(root, 'server');
    fs.mkdirSync(path.join(root, 'ws/1/Addons'), { recursive: true });
    fs.mkdirSync(path.join(root, 'ws/1/Keys'));
    fs.writeFileSync(path.join(root, 'ws/1/Addons/World.PBO'), 'pbo');
    fs.writeFileSync(path.join(root, 'ws/1/Keys/Author.bikey'), 'key');
    // A mod no longer configured, with its own key, one it shares with a configured mod, and the game's key.
    fs.mkdirSync(path.join(serverDir, '@old/keys'), { recursive: true });
    fs.mkdirSync(path.join(serverDir, 'keys'));
    for (const key of ['Old.bikey', 'author.bikey', 'dayz.bikey']) {
      fs.writeFileSync(path.join(serverDir, '@old/keys', key.toLowerCase()), 'key');
      fs.writeFileSync(path.join(serverDir, 'keys', key), 'key');
    }

    expect(installMods([{ id: '1', name: 'sahrani' }], (id) => path.join(root, 'ws', id), serverDir)).toEqual(['@sahrani']);
    expect(fs.readdirSync(path.join(serverDir, '@sahrani/addons'))).toEqual(['world.pbo']);
    expect(fs.existsSync(path.join(serverDir, '@old'))).toBe(false);
    expect(fs.readdirSync(path.join(serverDir, 'keys')).map((key) => key.toLowerCase()).sort()).toEqual(['author.bikey', 'dayz.bikey']);
  });

  it('drops a key that the next version of a configured mod no longer brings, and keeps the one it brings', () => {
    const root = tempDir();
    const serverDir = path.join(root, 'server');
    const source = path.join(root, 'ws/1');
    const mod = { id: '1', name: 'here' };
    fs.mkdirSync(path.join(source, 'keys'), { recursive: true });
    fs.writeFileSync(path.join(source, 'keys/Old.bikey'), 'old');
    fs.writeFileSync(path.join(source, 'keys/Kept.bikey'), 'kept');
    installMods([mod], () => source, serverDir);
    expect(fs.readdirSync(path.join(serverDir, 'keys')).sort()).toEqual(['kept.bikey', 'old.bikey']);

    // The next version, as SteamCMD leaves it: one key gone, the other one replaced.
    fs.rmSync(path.join(source, 'keys/Old.bikey'));
    fs.rmSync(path.join(source, 'keys/Kept.bikey'));
    fs.writeFileSync(path.join(source, 'keys/Kept.bikey'), 'kept, signed anew');
    installMods([mod], () => source, serverDir);
    expect(fs.readdirSync(path.join(serverDir, 'keys'))).toEqual(['kept.bikey']);
    expect(fs.readFileSync(path.join(serverDir, 'keys/kept.bikey'), 'utf8')).toBe('kept, signed anew');
  });

  it('leaves a current mirror as it is and still installs its keys', () => {
    const root = tempDir();
    const serverDir = path.join(root, 'server');
    const source = path.join(root, 'ws/1');
    const mod = { id: '1', name: 'here' };
    fs.mkdirSync(path.join(source, 'keys'), { recursive: true });
    fs.writeFileSync(path.join(source, 'meta.cpp'), 'meta');
    fs.writeFileSync(path.join(source, 'keys/Author.bikey'), 'key');
    installMods([mod], () => source, serverDir);
    fs.rmSync(path.join(serverDir, 'keys/author.bikey'));

    const link = vi.spyOn(fs, 'linkSync');
    try {
      expect(installMods([mod], () => source, serverDir)).toEqual(['@here']);
      expect(link).not.toHaveBeenCalled();
    } finally {
      link.mockRestore();
    }
    expect(mirrorOf(mod, source, serverDir)).toBe('current');
    expect(fs.readdirSync(path.join(serverDir, 'keys'))).toEqual(['author.bikey']);
  });

  it('refuses a mod that is not downloaded before it mirrors any other', () => {
    const root = tempDir();
    const serverDir = path.join(root, 'server');
    const modDir = (id: string) => path.join(root, 'ws', id);
    const here = { id: '1', name: 'here' };
    fs.mkdirSync(modDir('1'), { recursive: true });
    fs.writeFileSync(path.join(modDir('1'), 'meta.cpp'), 'meta');
    installMods([here], modDir, serverDir);
    // The next version of the first mod, and a second mod whose download failed.
    fs.rmSync(path.join(modDir('1'), 'meta.cpp'));
    fs.writeFileSync(path.join(modDir('1'), 'meta.cpp'), 'meta, the next version');

    expect(() => installMods([here, { id: '2', name: 'absent' }], modDir, serverDir)).toThrow('Mod absent (2) has not been downloaded');
    // Still to be mirrored, so the start that does it is the one that tells of the update.
    expect(mirrorOf(here, modDir('1'), serverDir)).toBe('outdated');
  });

  it.skipIf(process.platform === 'win32')('mirrors one of two files that differ only in case, and leaves both downloads as they are', () => {
    const root = tempDir();
    const serverDir = path.join(root, 'server');
    const source = path.join(root, 'ws/1');
    const mod = { id: '1', name: 'here' };
    fs.mkdirSync(source, { recursive: true });
    fs.writeFileSync(path.join(source, 'Meta.cpp'), 'first');
    fs.writeFileSync(path.join(source, 'meta.cpp'), 'second');

    installMods([mod], () => source, serverDir);
    expect(fs.readdirSync(path.join(serverDir, '@here'))).toEqual(['meta.cpp']);
    expect(fs.readFileSync(path.join(serverDir, '@here/meta.cpp'), 'utf8')).toBe('first');
    expect(fs.readFileSync(path.join(source, 'Meta.cpp'), 'utf8')).toBe('first');
    expect(fs.readFileSync(path.join(source, 'meta.cpp'), 'utf8')).toBe('second');
    expect(mirrorOf(mod, source, serverDir)).toBe('current');
  });
});

describe('mirrorOf', () => {
  const MOD = { id: '1', name: 'sahrani' };

  /** A downloaded mod with two files, a server folder and what a test does to them. */
  function workshop() {
    const root = tempDir();
    const serverDir = path.join(root, 'server');
    const source = path.join(root, 'ws/1');
    const twin = (file: string) => path.join(serverDir, '@sahrani', file);
    /** What SteamCMD does with a changed file: a new file in its place, never the old one rewritten. */
    const replace = (file: string, content: string) => {
      fs.rmSync(path.join(source, file), { force: true });
      fs.mkdirSync(path.dirname(path.join(source, file)), { recursive: true });
      fs.writeFileSync(path.join(source, file), content);
    };
    replace('Addons/World.PBO', 'world');
    replace('meta.cpp', 'meta');
    return {
      source,
      twin,
      replace,
      mirror: () => installMods([MOD], () => source, serverDir),
      mirrorOf: () => mirrorOf(MOD, source, serverDir),
    };
  }

  it('is missing before the first mirroring, current after it, and outdated once a file of the download is replaced, added or removed', () => {
    const { source, replace, mirror, mirrorOf } = workshop();
    expect(mirrorOf()).toBe('missing');
    mirror();
    expect(mirrorOf()).toBe('current');

    replace('Addons/World.PBO', 'world, the next version');
    expect(mirrorOf()).toBe('outdated');
    mirror();
    expect(mirrorOf()).toBe('current');

    replace('Addons/New.pbo', 'new');
    expect(mirrorOf()).toBe('outdated');
    mirror();
    fs.rmSync(path.join(source, 'meta.cpp'));
    expect(mirrorOf()).toBe('outdated');
    mirror();
    expect(mirrorOf()).toBe('current');
  });

  it('is outdated with a file the download does not have, or without the download, and current for a download without files', () => {
    const { source, twin, mirror, mirrorOf } = workshop();
    mirror();
    fs.writeFileSync(twin('addons/left.pbo'), 'left');
    expect(mirrorOf()).toBe('outdated');
    mirror();
    expect(mirrorOf()).toBe('current');

    fs.rmSync(source, { recursive: true });
    expect(mirrorOf()).toBe('outdated');
    fs.mkdirSync(source);
    mirror();
    expect(mirrorOf()).toBe('current');
  });

  it('knows a copy by its size and time where linking is impossible', () => {
    const { source, twin, replace, mirror, mirrorOf } = workshop();
    // Downloaded a while ago, so a copy made now only has the download's time when it was given it.
    const earlier = new Date(Date.now() - 3_600_000);
    for (const file of ['Addons/World.PBO', 'meta.cpp']) fs.utimesSync(path.join(source, file), earlier, earlier);
    const link = vi.spyOn(fs, 'linkSync').mockImplementation(() => {
      throw new Error('EPERM: operation not permitted, link');
    });
    try {
      mirror();
    } finally {
      link.mockRestore();
    }
    expect(fs.statSync(twin('meta.cpp'), { bigint: true }).ino).not.toBe(fs.statSync(path.join(source, 'meta.cpp'), { bigint: true }).ino);
    expect(mirrorOf()).toBe('current');

    // Another file of the same size, written now.
    replace('meta.cpp', 'atem');
    expect(mirrorOf()).toBe('outdated');
  });
});

describe('ServerController', () => {
  const MANUAL = { reason: 'manual restart' };
  const controllers: ServerController[] = [];
  afterEach(() => {
    controllers.splice(0).forEach((controller) => controller.detach());
    vi.useRealTimers();
  });

  /** A controller around a fake runner, with a fake Steam that records its update requests. */
  function setup(
    options: { updates?: Partial<UpdatePolicy>; autoStart?: boolean; rconPort?: number; readyTimeoutMs?: number; onUpdate?: (progress: (event: SteamEvent) => void) => unknown; findings?: Finding[] } = {},
  ) {
    const root = tempDir();
    const serverDir = path.join(root, 'server');
    fs.mkdirSync(serverDir);
    const store = new ConfigStore(path.join(root, 'instance.yaml'), path.join(root, 'content/content.yaml'), () => {});
    store.saveInstance({
      ...DEFAULT_INSTANCE,
      name: 'Test',
      autoStart: options.autoStart ?? false,
      updates: { ...DEFAULT_INSTANCE.updates, ...options.updates },
    });
    store.saveContent({ ...DEFAULT_CONTENT, mods: [{ id: '1', name: 'here' }, { id: '2', name: 'missing' }] });
    const modDir = (id: string) => path.join(root, 'ws', id);
    fs.mkdirSync(modDir('1'), { recursive: true });
    // As after an earlier start: both mods are mirrored, without files. The download of the second is gone since.
    for (const name of ['here', 'missing']) fs.mkdirSync(path.join(serverDir, `@${name}`));

    const updates: UpdateRequest[] = [];
    const events: string[] = [];
    /** The build Steam's manifest names, null while the game is not installed */
    let build: string | null = '100';
    const steam: ServerSteam = {
      configured: true,
      modDir,
      installedBuild: () => build,
      update: async (request, { progress } = {}) => {
        updates.push(request);
        await options.onUpdate?.(progress!);
        if (request.game) build ??= '100';
        fs.mkdirSync(modDir('2'), { recursive: true });
      },
    };
    let downloads = 0;
    const runner = new FakeRunner();
    const log = new LogBus(1500, () => {});
    const crashes: { startedAt: string; exit: GameExit }[] = [];
    let adminPassword = 'admin-one';
    const controller = new ServerController({
      serverDir,
      ports: { game: 2302, query: 2305, rcon: options.rconPort ?? 2306 },
      rconHost: '127.0.0.1',
      rconPassword: 'rcon',
      adminPassword: () => adminPassword,
      runner,
      store,
      steam,
      crashes: { record: (startedAt, exit) => `crash-${crashes.push({ startedAt, exit })}.md` },
      log,
      record: (type, text, data) => events.push(`${type}: ${text}${data?.report ? ` (${data.report})` : ''}${actor() ? ` (by ${actor()})` : ''}`),
      tracker: new PlayerTracker(),
      checkContent: () => options.findings ?? [],
      timing: {
        rconPollMs: 10,
        readyTimeoutMs: options.readyTimeoutMs ?? 60_000,
        unresponsiveMs: 50,
        stopRepeatMs: 50,
        killAfterMs: 150,
        killWaitMs: 50,
        crashRestartMs: 10,
      },
    });
    controller.attach();
    controllers.push(controller);
    return {
      controller,
      store,
      runner,
      log,
      serverDir,
      updates,
      events,
      crashes,
      managerLog: () => log.retained().filter((entry) => entry.source === 'manager').map((entry) => entry.text),
      modDir,
      rmMod: () => fs.rmSync(modDir('2'), { recursive: true }),
      /** What SteamCMD does when it downloads a version of a mod: a new file in the place of the one before. */
      download: (id: string) => {
        const file = path.join(modDir(id), 'addons', 'mod.pbo');
        fs.rmSync(file, { force: true });
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `version ${'+'.repeat(++downloads)}`);
      },
      setAdminPassword: (value: string) => (adminPassword = value),
      /** As before the first install */
      uninstall: () => (build = null),
    };
  }

  it('writes the admin password as it is at each start', async () => {
    const { controller, runner, serverDir, setAdminPassword } = setup();
    const cfg = () => fs.readFileSync(path.join(serverDir, 'serverDZ.cfg'), 'utf8');
    runner.connect();
    await controller.start();
    expect(cfg()).toContain('passwordAdmin = "admin-one";');

    setAdminPassword('admin-two');
    await controller.restart(MANUAL);
    expect(cfg()).toContain('passwordAdmin = "admin-two";');
    await controller.stop();
  });

  it('needs a restart after a change while the server is up, until it starts again', async () => {
    const { controller, runner } = setup();
    runner.connect();
    controller.markRestartNeeded();
    expect(controller.status().restartNeeded).toBe(false);

    await controller.start();
    controller.markRestartNeeded();
    expect(controller.status().restartNeeded).toBe(true);
    await controller.restart(MANUAL);
    expect(controller.status().restartNeeded).toBe(false);

    controller.markRestartNeeded();
    await controller.stop();
    expect(controller.status().restartNeeded).toBe(false);
  });

  it('needs no restart for mods that are moved and put back', async () => {
    const { controller, runner, store } = setup();
    runner.connect();
    await controller.start();
    const { content } = store.load();
    const [first, second] = content.mods;
    expect(controller.status().restartNeeded).toBe(false);

    store.saveContent({ ...content, mods: [second, first] });
    expect(controller.status().restartNeeded).toBe(true);
    store.saveContent(content);
    expect(controller.status().restartNeeded).toBe(false);
    // Nor for what no start reads.
    store.saveContent({ ...content, mods: [{ ...first!, title: 'Another title', unusedEconomyFiles: ['types.xml'] }, second] });
    expect(controller.status().restartNeeded).toBe(false);
    await controller.stop();
  });

  it('starts and stops the server through the runner', async () => {
    const { controller, runner, serverDir, events } = setup();
    runner.connect();
    await controller.start();
    expect(controller.status()).toMatchObject({ state: 'starting', installed: true, busy: false, runnerConnected: true, operation: 'Waiting for the server to accept players' });
    expect(runner.starts[0]).toContain('-port=2302');
    expect(fs.readFileSync(path.join(serverDir, 'serverDZ.cfg'), 'utf8')).toContain('hostname = "Test";');
    expect(fs.readFileSync(path.join(serverDir, 'battleye/beserver_x64.cfg'), 'utf8')).toContain('RConIP 0.0.0.0');

    await controller.stop();
    expect(runner.signals).toEqual(['SIGTERM']);
    expect(controller.status()).toMatchObject({ state: 'stopped', startedAt: null, operation: null });
    expect(events).toEqual(['started: Server started', 'stopped: Server stopped']);
  });

  it('updates per the settings on start, per the override on a restart, and always downloads missing mods', async () => {
    const { controller, runner, updates, rmMod } = setup({ updates: { game: false, mods: false } });
    runner.connect();
    await controller.start();
    expect(updates).toEqual([{ game: false, modIds: ['2'] }]);

    await controller.restart(MANUAL);
    expect(updates).toHaveLength(1); // nothing to do: settings off, every mod downloaded

    rmMod();
    await controller.restart({ ...MANUAL, update: { game: true, mods: true } });
    expect(updates[1]).toEqual({ game: true, modIds: ['1', '2'] });
    await controller.stop();

    const enabled = setup();
    enabled.runner.connect();
    await enabled.controller.start();
    expect(enabled.updates).toEqual([{ game: true, modIds: ['1', '2'] }]);
    await enabled.controller.stop();
  });

  it('shows where an update is, and drops that with the operation it belongs to', async () => {
    let report!: (event: SteamEvent) => void;
    let release!: () => void;
    const { controller, runner } = setup({
      onUpdate: (progress) => {
        report = progress;
        return new Promise<void>((resolve) => (release = resolve));
      },
    });
    runner.connect();
    const started = controller.start();
    await vi.waitFor(() => expect(report).toBeDefined());
    expect(controller.status()).toMatchObject({ state: 'updating', operation: 'Updating game and 2 mods', progress: null });

    report({ kind: 'game', phase: 'downloading', percent: 45, bytes: { done: 45, total: 100 } });
    expect(controller.status().progress).toEqual({ step: 'Downloading the game', percent: 45, bytes: { done: 45, total: 100 } });
    report({ kind: 'mod', id: '1' });
    report({ kind: 'mod-done', id: '1' });
    report({ kind: 'attempt', attempt: 2, attempts: 3 });
    report({ kind: 'mod', id: '2' });
    // The sentence stays; the step names the mod by its place and its name.
    expect(controller.status()).toMatchObject({
      operation: 'Updating game and 2 mods',
      progress: { step: 'Mod 2 of 2: missing (attempt 2 of 3)', series: { index: 2, count: 2 } },
    });

    release();
    await started;
    expect(controller.status()).toMatchObject({ state: 'starting', operation: 'Waiting for the server to accept players', progress: null });
    await controller.stop();
    expect(controller.status()).toMatchObject({ operation: null, progress: null });
  });

  it('records a mod downloaded ahead as updated when the next start loads it, also for a server taken over', async () => {
    const { controller, runner, events, download } = setup({ updates: { game: false, mods: false } });
    runner.game = { pid: 42, startedAt: new Date(Date.now() - 5000).toISOString() };
    runner.connect();
    download('1');
    await controller.restart(MANUAL);
    expect(events).toEqual(['updated: Mod updated: here', 'restarted: Restarted: manual restart']);

    // Loaded now: the next start has nothing new.
    await controller.restart(MANUAL);
    expect(events).toEqual(['updated: Mod updated: here', 'restarted: Restarted: manual restart', 'restarted: Restarted: manual restart']);
    await controller.stop();
  });

  it('records a mod update once, also when the start that loads it fails after the mirroring and is retried', async () => {
    const { controller, runner, events, download } = setup({ updates: { game: false, mods: false } });
    runner.connect();
    await controller.start();
    download('1');
    // The launch fails twice, each time after the mods were mirrored again.
    runner.failStarts = 2;
    await expect(controller.restart(MANUAL)).rejects.toThrow('Could not start the server');
    await vi.waitFor(() => expect(events.at(-1)).toBe('started: Server started'));
    expect(runner.starts).toHaveLength(4);
    expect(events.filter((event) => event.startsWith('updated'))).toEqual(['updated: Mod updated: here']);
    await controller.stop();
  });

  it('shows a mod downloaded while the game runs as downloaded and not loaded, until the next start loads it', async () => {
    const { controller, runner, serverDir, modDir, download } = setup({ updates: { game: false, mods: false } });
    const mods = [{ id: '1', name: 'here' }];
    const versions = { installed: 1000, latest: 1000 };
    const watcher = new UpdateWatcher({
      steam: { installedBuild: () => '100', installedMods: () => new Map([['1', versions.installed], ['3', 1000]]), latestBuild: async () => '100' },
      workshop: { details: async () => new Map([['1', { title: 'Here', timeUpdated: versions.latest }], ['3', { title: 'Added', timeUpdated: 1000 }]]) },
      mods: () => mods,
      downloadedAhead: (mod) => mirrorOf(mod, modDir(mod.id), serverDir) === 'outdated',
      busy: () => controller.busy,
      log: () => {},
    });
    const shown = async () => {
      await watcher.check();
      return watcher.state().mods;
    };
    download('1');
    runner.connect();
    await controller.start();
    expect(await shown()).toMatchObject([{ available: false, downloaded: false }]);

    versions.latest = 2000;
    expect(await shown()).toMatchObject([{ available: true, downloaded: false }]);
    // The download ahead, while the game runs the files it was started with.
    download('1');
    versions.installed = 2000;
    expect(await shown()).toMatchObject([{ available: true, downloaded: true }]);

    // A mod added to the list meanwhile is no update, also when its download is there already: it waits for the next start.
    download('3');
    mods.push({ id: '3', name: 'added' });
    expect(await shown()).toMatchObject([{ available: true, downloaded: true }, { id: '3', available: false, downloaded: false }]);

    await controller.restart(MANUAL);
    expect(await shown()).toMatchObject([{ available: false, downloaded: false }, { available: false, downloaded: false }]);
    await controller.stop();
  });

  it('leaves files a mod wrote into the mission as they are across a start', async () => {
    const { controller, runner, serverDir } = setup();
    const settings = path.join(serverDir, 'mpmissions', DEFAULT_CONTENT.mission, 'expansion/settings/General.json');
    fs.mkdirSync(path.dirname(settings), { recursive: true });
    fs.writeFileSync(settings, '{"written":"by a mod"}');
    runner.connect();
    await controller.start();
    await controller.stop();
    await controller.start();
    expect(fs.readFileSync(settings, 'utf8')).toBe('{"written":"by a mod"}');
    await controller.stop();
  });

  it('is starting until RCon answers, then running, and knows how many players are online only while RCon answers', async () => {
    const rcon = await fakeRconServer('rcon');
    const { controller, runner } = setup({ rconPort: rcon.port });
    expect(controller.runStatus().playersOnline).toBeNull();
    runner.connect();
    await controller.start();
    expect(controller.state).toBe('starting');
    expect(controller.runStatus().playersOnline).toBeNull();
    await vi.waitFor(() => expect(controller.status()).toMatchObject({ state: 'running', rconConnected: true, operation: null }));
    await vi.waitFor(() => expect(controller.runStatus().playersOnline).toBe(1));
    expect(controller.status()).not.toHaveProperty('playersOnline');
    await controller.stop();
    expect(controller.runStatus().playersOnline).toBeNull();
    rcon.close();
  });

  it('escalates a stop with clean requests and kills the game only at the end, recording the kill', async () => {
    const { controller, runner, events } = setup();
    runner.connect();
    await controller.start();
    runner.ignored = ['SIGTERM'];
    const begun = Date.now();
    await controller.stop();
    expect(Date.now() - begun).toBeGreaterThanOrEqual(150);
    expect(runner.signals).toEqual(['SIGTERM', 'SIGTERM', 'SIGKILL']);
    expect(controller.status()).toMatchObject({ state: 'stopped', startedAt: null });
    expect(events).toEqual(['started: Server started', expect.stringMatching(/^killed: Server did not shut down within .+ and was killed$/), 'stopped: Server stopped']);
  });

  it('knows whether the game last ended cleanly: by an exit code, not by a signal, also after a takeover', async () => {
    const { controller, runner } = setup();
    expect(controller.cleanStop).toBe(true);
    runner.connect();
    await controller.start();
    await controller.stop();
    expect(controller.cleanStop).toBe(true);

    // Killed at the end of a stop.
    await controller.start();
    runner.ignored = ['SIGTERM'];
    await controller.stop();
    expect(controller.cleanStop).toBe(false);

    // Ended on its own with a code, then by a crash signal.
    runner.ignored = [];
    await controller.start();
    runner.exit({ code: 255 });
    await vi.waitFor(() => expect(controller.state).toBe('stopped'));
    expect(controller.cleanStop).toBe(true);
    await controller.start();
    runner.exit({ signal: 'SIGSEGV' });
    await vi.waitFor(() => expect(controller.state).toBe('stopped'));
    expect(controller.cleanStop).toBe(false);

    // A run the server container lost with itself, without an exit: not clean either.
    runner.ignored = [];
    await controller.start();
    await controller.stop();
    expect(controller.cleanStop).toBe(true);
    await controller.start();
    runner.disconnect();
    runner.game = undefined;
    runner.connect();
    expect(controller.state).toBe('stopped');
    expect(controller.cleanStop).toBe(false);
    await controller.stop();

    // A new manager learns it from the runner's last exit.
    const restarted = setup();
    restarted.runner.connect({ exit: { code: null, signal: 'SIGKILL', at: new Date().toISOString(), startedAt: new Date(Date.now() - 1000).toISOString() } });
    expect(restarted.controller.cleanStop).toBe(false);
  });

  it('names a run by its start, also when a stop and the next start fall into the same millisecond', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { controller, runner, events } = setup();
    runner.connect();
    await controller.start();
    // From here the clock stands still: the exit of the stopped run has the time of the next start.
    vi.setSystemTime(Date.now() + 1000);
    await controller.restart(MANUAL);
    // Taken for the exit of the new run, it would have ended that run and been recorded as a crash at once.
    expect(controller.state).toBe('starting');
    expect(events).toEqual(['started: Server started', 'restarted: Restarted: manual restart']);
    await controller.stop();
  });

  it('reports a running server that stops answering RCon once, and once when it answers again', async () => {
    const rcon = await fakeRconServer('rcon');
    const { controller, runner, events } = setup({ rconPort: rcon.port });
    runner.connect();
    // Started by a user, but what the supervision notices later is the manager's own news.
    await actingAs('mia', () => controller.start());
    await vi.waitFor(() => expect(controller.status()).toMatchObject({ state: 'running', rconConnected: true, unresponsiveSince: null }));

    // The game drops the connection and lets nobody in again.
    const lost = new Date().toISOString();
    rcon.refuse(true);
    controller['rcon'].close();
    await vi.waitFor(() => expect(controller.status().unresponsiveSince).not.toBeNull());
    expect(controller.status().unresponsiveSince! >= lost).toBe(true);
    expect(controller.status().state).toBe('running');
    // Reported once, however often the login is refused again.
    const tried = rcon.logins();
    await vi.waitFor(() => expect(rcon.logins()).toBeGreaterThanOrEqual(tried + 3));
    expect(events).toEqual(['started: Server started (by mia)', 'unresponsive: Server stopped responding']);

    rcon.refuse(false);
    await vi.waitFor(() => expect(controller.status()).toMatchObject({ rconConnected: true, unresponsiveSince: null }));
    expect(events.at(-1)).toBe('responsive: Server responds again');
    await controller.stop();
    rcon.close();
  });

  it('counts the server as running when RCon does not answer in time', async () => {
    const rcon = await fakeRconServer('another password');
    const { controller, runner } = setup({ readyTimeoutMs: 20, rconPort: rcon.port });
    runner.connect();
    await controller.start();
    await vi.waitFor(() => expect(controller.status()).toMatchObject({ state: 'running', rconConnected: false }));
    // It never answered in this run: still starting up, not a server that stopped responding.
    const tried = rcon.logins();
    await vi.waitFor(() => expect(rcon.logins()).toBeGreaterThanOrEqual(tried + 3));
    expect(controller.status().unresponsiveSince).toBeNull();
    await controller.stop();
    rcon.close();
  });

  it('starts on boot once the server container answers', async () => {
    const { controller, runner, events } = setup({ autoStart: true });
    expect(controller.status()).toMatchObject({ state: 'stopped', runnerConnected: false });
    runner.connect();
    await vi.waitFor(() => expect(events).toEqual(['started: Server started']));
    expect(runner.starts).toHaveLength(1);
  });

  it('never installs on its own: a server that is not installed waits for its first start', async () => {
    const { controller, runner, serverDir, updates, events, managerLog, uninstall } = setup({ autoStart: true });
    // Nothing was ever installed or started here.
    uninstall();
    for (const entry of ['@here', '@missing']) fs.rmSync(path.join(serverDir, entry), { recursive: true });
    runner.connect();
    expect(managerLog()).toContain('Server is not installed. Install it with "Install and start" in the UI.');
    expect(controller.status()).toMatchObject({ state: 'stopped', busy: false, installed: false });
    expect(updates).toEqual([]);

    // The Start button installs it, with the mods, and starts it.
    await controller.start();
    expect(updates).toEqual([{ game: true, modIds: ['1', '2'] }]);
    expect(controller.status()).toMatchObject({ state: 'starting', installed: true });
    expect(events).toEqual(['updated: Game installed: build 100', 'updated: Mods installed: here, missing', 'started: Server started']);
    await controller.stop();
  });

  it('leaves a server stopped that a start by hand could not start: no operation after it installs or starts it', async () => {
    const { controller, runner, updates, events, uninstall } = setup({ onUpdate: () => Promise.reject(new Error('Steam is down')) });
    uninstall();
    runner.connect();
    // "Install and start" fails: nothing is installed, and nobody tries again.
    await expect(controller.start()).rejects.toThrow('Steam is down');
    expect(updates).toHaveLength(1);

    // A backup or a config package import runs with the server stopped and leaves it stopped.
    await controller.whileStopped('Creating backup', async () => {});
    expect(updates).toHaveLength(1);
    expect(runner.starts).toEqual([]);
    expect(controller.status()).toMatchObject({ state: 'stopped', installed: false });
    expect(events).toEqual(['update-failed: Update failed: Steam is down']);

    // The same for an installed server whose launch failed, and for a restart of a stopped server.
    const launching = setup();
    launching.runner.connect();
    launching.runner.failStarts = 2;
    await expect(launching.controller.start()).rejects.toThrow('Could not start the server');
    await expect(launching.controller.restart(MANUAL)).rejects.toThrow('Could not start the server');
    await launching.controller.whileStopped('Creating backup', async () => {});
    expect(launching.runner.starts).toHaveLength(2);
    expect(launching.controller.state).toBe('stopped');
    expect(launching.events).toEqual([]);
  });

  it('checks the config only while its files are at rest: not before the install and not during an operation', async () => {
    const findings: Finding[] = [{ severity: 'warning', message: 'Something to look at' }];
    const { controller, runner, uninstall } = setup({ findings });
    runner.connect();
    expect(controller.configCheck()).toEqual({ state: 'checked', findings });

    let during: ConfigCheck | undefined;
    await controller.whileStopped('Restoring backup', async () => void (during = controller.configCheck()));
    expect(during).toEqual({ state: 'busy' });
    expect(controller.configCheck()).toEqual({ state: 'checked', findings });

    uninstall();
    expect(controller.configCheck()).toEqual({ state: 'not-installed' });
  });

  it('takes over a running server on boot and supervises it', async () => {
    const { controller, runner, events, crashes, log } = setup({ autoStart: true });
    const startedAt = new Date(Date.now() - 5000).toISOString();
    runner.game = { pid: 42, startedAt };
    runner.connect();
    expect(controller.status()).toMatchObject({ state: 'starting', startedAt, busy: false });
    expect(runner.starts).toEqual([]);
    expect(events).toEqual([]);

    // Game output keeps the time it was written, also when it is replayed later.
    runner.listener!.line('Mission read.', '2026-12-01T10:00:00.000Z');
    expect(log.retained().at(-1)).toMatchObject({ source: 'server', text: 'Mission read.', at: '2026-12-01T10:00:00.000Z' });

    // A crash of the adopted server is reported and restarted like any other.
    runner.exit({ code: 1 });
    await vi.waitFor(() => expect(runner.starts).toHaveLength(1));
    expect(events).toEqual(['crashed: Crashed. Starting again in 0.01 s (crash-1.md)', 'started: Server started']);
    expect(crashes).toEqual([{ startedAt, exit: expect.objectContaining({ code: 1 }) }]);
  });

  it('retries a failed unattended start with growing pauses, then gives up at the crash limit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const failing = 'Start failed: Server container: Could not start the server';
    const retried = setup({ autoStart: true });
    retried.runner.failStarts = 2;
    retried.runner.connect();
    await vi.advanceTimersByTimeAsync(30);
    expect(retried.events).toEqual([`start-failed: ${failing}. Starting again in 0.01 s`, `start-failed: ${failing}. Starting again in 0.02 s`, 'started: Server started']);

    const hopeless = setup({ autoStart: true });
    hopeless.runner.failStarts = 100;
    hopeless.runner.connect();
    await vi.advanceTimersByTimeAsync(150);
    expect(hopeless.events.at(-1)).toBe(`start-failed: ${failing}. Automatic start stopped after 5 failures within 10 minutes`);
    // Longer than the longest pause between retries: nothing tries again.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(hopeless.runner.starts).toHaveLength(5);
    expect(hopeless.controller.status().lastError).toContain('Automatic start stopped');
  });

  it('retries the start when a restart could not start the server again', async () => {
    const { controller, runner, events } = setup();
    runner.connect();
    await controller.start();
    runner.failStarts = 1;
    await expect(controller.restart(MANUAL)).rejects.toThrow('Could not start the server');
    await vi.waitFor(() => expect(events.at(-1)).toBe('started: Server started'));
    expect(events).toEqual(['started: Server started', 'start-failed: Start failed: Server container: Could not start the server. Starting again in 0.01 s', 'started: Server started']);
    await controller.stop();
  });

  it('takes the game over when the answer to the start got lost, or the container already runs one', async () => {
    const { controller, runner, events } = setup();
    runner.connect();
    runner.loseAnswer = true;
    await controller.start();
    expect(controller.status()).toMatchObject({ state: 'starting', startedAt: runner.game!.startedAt });
    await controller.stop();
    expect(runner.signals).toEqual(['SIGTERM']);
    expect(runner.game).toBeUndefined();

    runner.game = { pid: 7, startedAt: new Date(Date.now() + 1).toISOString() };
    await controller.start();
    expect(controller.status().startedAt).toBe(runner.game.startedAt);
    await controller.stop();
    expect(runner.game).toBeUndefined();
    expect(events).toEqual(['started: Server started', 'stopped: Server stopped', 'started: Server started', 'stopped: Server stopped']);
  });

  it('lets an operation in progress finish when the server container shuts down', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    /** Longer than any pause of the controller: whatever would follow has happened. */
    const muchLater = () => vi.advanceTimersByTimeAsync(10 * 60_000);
    const { controller, runner, events } = setup();
    runner.connect();
    await controller.start();
    const stopping = controller.stop();
    runner.listener!.stopping();
    await muchLater();
    await stopping;
    expect(events).toEqual(['started: Server started', 'stopped: Server stopped']);
    expect(runner.signals).toEqual(['SIGTERM']);

    // A restart cannot start the game again while the container shuts down, and nothing retries.
    runner.disconnect();
    runner.connect();
    await controller.start();
    const restarting = expect(controller.restart(MANUAL)).rejects.toThrow('The server container is shutting down');
    runner.listener!.stopping();
    await muchLater();
    await restarting;
    expect(runner.starts).toHaveLength(2);
    expect(events.filter((event) => event.startsWith('start-failed'))).toEqual([]);
  });

  it('logs a failing RCon login once per run', async () => {
    const rcon = await fakeRconServer('another password');
    const { controller, runner, managerLog } = setup({ rconPort: rcon.port });
    runner.connect();
    await controller.start();
    // Logged once, however often the login is rejected.
    await vi.waitFor(() => expect(rcon.logins()).toBeGreaterThanOrEqual(3));
    expect(managerLog().filter((text) => text.startsWith('RCon not connected'))).toEqual(['RCon not connected: RCon login rejected']);
    await controller.stop();
    rcon.close();
  });

  it('tells whoever watches of each exit of the game, a crash as well as a stop', async () => {
    const { controller, runner } = setup();
    let exits = 0;
    controller.watchExits(() => exits++);
    runner.connect();
    await controller.start();
    runner.exit({ signal: 'SIGSEGV' });
    expect(exits).toBe(1);
    await vi.waitFor(() => expect(runner.game).toBeDefined());
    await controller.stop();
    expect(exits).toBe(2);
  });

  it('counts a long-running server it takes over as running', () => {
    const { controller, runner } = setup();
    runner.game = { pid: 42, startedAt: new Date(Date.now() - 3_600_000).toISOString() };
    runner.connect();
    expect(controller.status()).toMatchObject({ state: 'running', operation: null });
  });

  it('ignores exits of earlier runs, whatever their time', () => {
    const { controller, runner } = setup();
    const now = new Date().toISOString();
    runner.game = { pid: 42, startedAt: now };
    runner.connect();
    runner.listener!.exit({ code: 0, signal: null, at: now, startedAt: new Date(Date.now() - 60_000).toISOString() });
    expect(controller.status().state).toBe('starting');
  });

  it('leaves the server running when the manager shuts down', async () => {
    const { controller, runner } = setup();
    runner.connect();
    await controller.start();
    controller.detach();
    expect(runner.closed).toBe(true);
    expect(runner.signals).toEqual([]);
    expect(runner.game).toBeDefined();
  });

  it('shuts the server down through RCon when the server container stops, and starts again once it is back', async () => {
    let runner: FakeRunner | undefined;
    const commands: string[] = [];
    const rcon = await fakeRconServer('rcon', (command) => {
      commands.push(command);
      if (command === '#shutdown') setTimeout(() => runner!.exit({ code: 0 }), 1);
    });
    const instance = setup({ autoStart: true, rconPort: rcon.port });
    runner = instance.runner;
    const { controller, events } = instance;
    runner.connect();
    await vi.waitFor(() => expect(controller.status()).toMatchObject({ state: 'running', rconConnected: true }));

    runner.listener!.stopping();
    await vi.waitFor(() => expect(events.at(-1)).toBe('stopped: Server stopped: the server container shut down'));
    expect(commands).toContain('#shutdown');
    expect(runner.signals).toEqual([]);
    expect(controller.status()).toMatchObject({ state: 'stopped', startedAt: null });

    // The runner went away and came back: decided again as on boot, with no crash recorded.
    runner.disconnect();
    runner.connect();
    await vi.waitFor(() => expect(runner.starts).toHaveLength(2));
    expect(events.filter((event) => event.startsWith('crashed'))).toEqual([]);
    await controller.stop();
    rcon.close();
  });

  it('runs work with the server stopped and starts it again, unless the work failed after it began to change things', async () => {
    const { controller, runner, events } = setup();
    runner.connect();
    await controller.start();
    const seen: string[] = [];
    await controller.whileStopped('Restoring backup', async (changing) => {
      changing();
      seen.push(`${controller.state} ${controller.status().operation} busy=${controller.busy}`);
    });
    expect(seen).toEqual(['stopped Restoring backup busy=true']);
    expect(runner.starts).toHaveLength(2);
    expect(controller.state).toBe('starting');

    const broken = (changing: () => void) => {
      changing();
      return Promise.reject(new Error('broken'));
    };
    await expect(controller.whileStopped('Restoring backup', async (changing) => broken(changing))).rejects.toThrow('broken');
    expect(runner.starts).toHaveLength(2);
    expect(controller.status()).toMatchObject({ state: 'stopped', lastError: 'broken' });

    // A stopped server stays stopped, whatever becomes of the work.
    await controller.whileStopped('Importing config package', async () => {});
    await expect(controller.whileStopped('Creating backup', async () => Promise.reject(new Error('no space')))).rejects.toThrow('no space');
    expect(runner.starts).toHaveLength(2);
    expect(events).toEqual(['started: Server started']);
  });

  it('restarts through the same downtime: the work of a restart runs with the game stopped, and a server that was down is started', async () => {
    const { controller, runner, updates } = setup();
    runner.connect();
    const seen: string[] = [];
    const work = { operation: 'Creating backup', task: async () => void seen.push(`${controller.state} ${controller.status().operation} game=${Boolean(runner.game)}`) };
    // A server that is down: the work runs, then it is started, with the updates this restart names.
    await controller.restart({ ...MANUAL, work, update: { game: true, mods: false } });
    expect(seen).toEqual(['stopped Creating backup game=false']);
    expect(runner.starts).toHaveLength(1);
    expect(updates).toEqual([{ game: true, modIds: ['2'] }]);

    await controller.restart({ ...MANUAL, work });
    expect(seen).toHaveLength(2);
    expect(runner.signals).toEqual(['SIGTERM']);
    expect(runner.starts).toHaveLength(2);
    expect(controller.state).toBe('starting');
    await controller.stop();
  });

  it('counts a server about to be started again after a crash as running', async () => {
    const { controller, runner, events } = setup();
    runner.connect();
    await controller.start();
    runner.exit({ code: 1 });
    await controller.whileStopped('Creating backup', async () => {});
    expect(runner.starts).toHaveLength(2);
    expect(events).toEqual(['started: Server started', 'crashed: Crashed. Starting again in 0.01 s (crash-1.md)']);
    expect(controller.state).toBe('starting');
    await controller.stop();
  });

  it('starts the game again after work that failed before it changed anything, and still reports the failure', async () => {
    const { controller, runner, events } = setup();
    runner.connect();
    await controller.start();
    const fail = () => controller.whileStopped('Creating backup', async () => Promise.reject(new Error('no space')));
    await expect(fail()).rejects.toThrow('no space');
    expect(runner.starts).toHaveLength(2);
    expect(controller.status()).toMatchObject({ state: 'starting', lastError: 'no space' });

    // A failed start after it is retried as usual; the work's failure stays the outcome.
    runner.failStarts = 1;
    await expect(fail()).rejects.toThrow('no space');
    expect(controller.status().lastError).toBe('no space');
    await vi.waitFor(() => expect(events.at(-1)).toBe('started: Server started'));
    expect(events.filter((event) => event.startsWith('start-failed'))).toHaveLength(1);
    await controller.stop();
  });

  it('deletes old logs first on each start, before downloads and config', async () => {
    let duringUpdate = -1;
    const logs = () => fs.readdirSync(instance.serverDir).filter((name) => name.startsWith('error_')).length;
    const instance = setup({ onUpdate: () => (duringUpdate = logs()) });
    for (let index = 1; index <= 25; index++) {
      const file = path.join(instance.serverDir, `error_${index}.log`);
      fs.writeFileSync(file, '');
      fs.utimesSync(file, index, index);
    }
    instance.runner.connect();
    await instance.controller.start();
    expect(duringUpdate).toBe(DEFAULT_INSTANCE.keepLogs);
    expect(logs()).toBe(DEFAULT_INSTANCE.keepLogs);
    await instance.controller.stop();
  });

  it('fails clearly while the server container is unreachable, and keeps a server it could not stop', async () => {
    const { controller, runner, events } = setup();
    await expect(controller.start()).rejects.toThrow('The server container is not reachable');
    expect(controller.status()).toMatchObject({ state: 'stopped', runnerConnected: false, lastError: 'The server container is not reachable' });

    runner.connect();
    await controller.start();
    runner.disconnect();
    await expect(controller.stop()).rejects.toThrow('not reachable');
    // The game still runs: everything as it was, still supervised.
    expect(controller.status()).toMatchObject({ runnerConnected: false, state: 'starting', operation: 'Waiting for the server to accept players' });

    runner.connect();
    await controller.stop();
    expect(controller.status()).toMatchObject({ state: 'stopped', startedAt: null });
    expect(events).toEqual(['started: Server started', 'stopped: Server stopped']);
  });

  it('still wants a server it could not stop: a later crash is restarted', async () => {
    const { controller, runner, events } = setup();
    runner.connect();
    await controller.start();
    runner.disconnect();
    await expect(controller.stop()).rejects.toThrow('not reachable');
    runner.connect();
    runner.exit({ code: 1 });
    await vi.waitFor(() => expect(events.at(-1)).toBe('started: Server started'));
    expect(events).toEqual(['started: Server started', 'crashed: Crashed. Starting again in 0.01 s (crash-1.md)', 'started: Server started']);
    await controller.stop();
  });

  it('takes the exit after a shutdown request that got through as the stop, also when a later step failed', async () => {
    const rcon = await fakeRconServer('rcon');
    const { controller, runner, events } = setup({ rconPort: rcon.port });
    runner.connect();
    await controller.start();
    await vi.waitFor(() => expect(controller.status().rconConnected).toBe(true));
    // `#shutdown` reaches the game, the SIGTERM after it does not reach the server container.
    runner.disconnect();
    await expect(controller.stop()).rejects.toThrow('not reachable');
    runner.connect();
    runner.exit({ code: 255 });
    // A crash would be recorded at once, with the start after it ahead.
    expect(controller.state).toBe('stopped');
    expect(runner.starts).toHaveLength(1);
    expect(events).toEqual(['started: Server started']);
    rcon.close();
  });
});
