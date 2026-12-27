import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RestartOptions } from '../server/controller.js';
import { DEFAULT_INSTANCE } from '../shared/defaults.js';
import { reasonText } from '../shared/restart.js';
import type { InstanceConfig, ModRef, RestartReason, ServerState } from '../shared/types.js';
import type { UpdateOptions, UpdateRequest } from '../steam/steamcmd.js';
import { settle } from '../testing.js';
import { Maintenance, type MaintainedServer } from './maintenance.js';
import { nextOccurrence, RestartPlanner, type PlanSettings, type ServerView } from './plan.js';
import { UpdateWatcher } from './updates.js';

const at = (time: string, day = 1) => new Date(`2026-12-0${day}T${time}:00`);
const minutes = (count: number) => count * 60_000;
const later = (date: Date, count: number) => new Date(date.getTime() + minutes(count));

const SAHRANI = { id: '2', title: 'Sahrani' };
const CF = { id: '1', title: 'CF' };
const SETTINGS: PlanSettings = { times: ['22:00'], warnMinutes: [15, 5, 1], message: 'Restart in {minutes} min: {reason}.' };
const up = (view: Partial<ServerView> = {}): ServerView => ({ up: true, busy: false, startedAt: at('10:00'), playersOnline: 3, ...view });

describe('nextOccurrence', () => {
  it('picks the next local time today or tomorrow', () => {
    expect(nextOccurrence(['04:00', '16:00'], at('10:30'))).toEqual(at('16:00'));
    expect(nextOccurrence(['04:00', '16:00'], at('16:00'))).toEqual(at('04:00', 2));
    expect(nextOccurrence([], at('10:30'))).toBeNull();
  });
});

describe('RestartPlanner', () => {
  it('merges requests: the earlier time wins, reasons are united', () => {
    const planner = new RestartPlanner(at('14:00'));
    planner.request([{ kind: 'mods', mods: [SAHRANI] }], at('14:05'));
    // The schedule is far away and stays out of this restart.
    expect(planner.current(up(), SETTINGS)).toEqual({ at: at('14:05'), reasons: [{ kind: 'mods', mods: [SAHRANI] }] });

    expect(planner.request([{ kind: 'manual' }], at('14:30'))).toBe(true);
    expect(planner.request([{ kind: 'mods', mods: [CF] }, { kind: 'game', build: '7' }], at('14:03'))).toBe(true);
    expect(planner.request([{ kind: 'manual' }], at('14:40'))).toBe(false);
    const plan = planner.current(up(), SETTINGS)!;
    expect(plan.at).toEqual(at('14:03'));
    expect(reasonText(plan.reasons)).toBe('manual restart, game update, mod update (Sahrani, CF)');
  });

  it('serves the scheduled time with a request close to it', () => {
    const planner = new RestartPlanner(at('21:40'));
    planner.request([{ kind: 'mods', mods: [SAHRANI] }], at('21:45'));
    expect(planner.current(up(), SETTINGS)).toEqual({ at: at('21:45'), reasons: [{ kind: 'schedule' }, { kind: 'mods', mods: [SAHRANI] }] });

    const late = new RestartPlanner(at('21:58'));
    late.request([{ kind: 'game', build: '7' }], at('22:03'));
    expect(late.current(up(), SETTINGS)?.at).toEqual(at('22:00'));
  });

  it('skips a scheduled time when the server was restarted shortly before', () => {
    const planner = new RestartPlanner(at('21:46'));
    const settings = { ...SETTINGS, times: ['22:00', '04:00'] };
    expect(planner.current(up({ startedAt: at('21:45') }), settings)?.at).toEqual(at('04:00', 2));
    expect(planner.current(up({ startedAt: at('21:20') }), settings)?.at).toEqual(at('22:00'));
    expect(planner.current(up({ up: false }), settings)).toBeNull();
  });

  it('restarts an empty server right away for updates, but keeps the schedule', () => {
    const planner = new RestartPlanner(at('20:00'));
    const empty = up({ playersOnline: 0 });
    expect(planner.tick(at('20:00'), empty, SETTINGS)).toEqual([]);
    planner.request([{ kind: 'game', build: '7' }], at('20:05'));
    // Players unknown: count down.
    expect(planner.tick(at('20:01'), up({ playersOnline: null }), SETTINGS)).toEqual([{ type: 'say', text: 'Restart in 4 min: game update.' }]);
    expect(planner.tick(at('20:01'), up({ playersOnline: 0, busy: true }), SETTINGS)).toEqual([]);
    expect(planner.tick(at('20:01'), empty, SETTINGS)).toEqual([{ type: 'restart', reasons: [{ kind: 'game', build: '7' }] }]);
    expect(planner.current(empty, SETTINGS)?.reasons).toEqual([{ kind: 'schedule' }]);
  });

  it('announces each threshold once, only the closest when several are crossed', () => {
    const planner = new RestartPlanner(at('21:00'));
    const say = (time: Date) => planner.tick(time, up(), SETTINGS);
    expect(say(at('21:44'))).toEqual([]);
    expect(say(at('21:46'))).toEqual([{ type: 'say', text: 'Restart in 14 min: scheduled restart.' }]);
    expect(say(at('21:47'))).toEqual([]);
    expect(say(new Date('2026-12-01T21:59:30'))).toEqual([{ type: 'say', text: 'Restart in 1 min: scheduled restart.' }]);
    expect(say(new Date('2026-12-01T21:59:45'))).toEqual([]);
    expect(say(at('22:00'))).toEqual([{ type: 'restart', reasons: [{ kind: 'schedule' }] }]);
    expect(planner.current(up(), SETTINGS)?.at).toEqual(at('22:00', 2));
  });

  it('names a reason added after a warning at the next threshold, without extra messages', () => {
    const planner = new RestartPlanner(at('21:00'));
    expect(planner.tick(at('21:46'), up(), SETTINGS)).toHaveLength(1);
    planner.request([{ kind: 'mods', mods: [SAHRANI] }], at('22:10'));
    expect(planner.tick(at('21:50'), up(), SETTINGS)).toEqual([]);
    expect(planner.tick(at('21:55'), up(), SETTINGS)).toEqual([
      { type: 'say', text: 'Restart in 5 min: scheduled restart, mod update (Sahrani).' },
    ]);
  });

  it('cancels the plan and skips its scheduled time', () => {
    const planner = new RestartPlanner(at('21:00'));
    planner.tick(at('21:46'), up(), SETTINGS);
    planner.request([{ kind: 'manual' }], at('21:50'));
    expect(planner.cancel(up(), SETTINGS)).toMatchObject({ warned: true, plan: { at: at('21:50') } });
    expect(planner.current(up(), SETTINGS)?.at).toEqual(at('22:00', 2));
    expect(planner.tick(at('22:00'), up(), SETTINGS)).toEqual([]);
  });
});

// --- Maintenance with a fake server and fake Steam ----------------------------

let now: Date;
const clock = () => now;
/** The backup work the coordinator is given for its restarts */
const BACKUP = { operation: 'Creating backup', task: async () => {} };

class FakeServer implements MaintainedServer {
  busy = false;
  state: ServerState = 'running';
  startedAt: string | null = at('10:00').toISOString();
  players = 2;
  said: string[] = [];
  restarts: RestartOptions[] = [];
  onRestart = () => {};
  private readonly exitListeners: (() => void)[] = [];

  runStatus() {
    return {
      state: this.state,
      startedAt: this.startedAt,
      rconConnected: true,
      players: Array.from({ length: this.players }, (_, slot) => ({ slot, name: `p${slot}`, guid: '', ping: 0, lobby: false, since: '' })),
      playersOnline: this.players,
    };
  }
  async start() {}
  async stop() {}
  async restart(options: RestartOptions) {
    this.restarts.push(options);
    this.onRestart();
    this.startedAt = now.toISOString();
  }
  watchExits(listener: () => void) {
    this.exitListeners.push(listener);
  }
  /** The game exits on its own, a crash for instance. */
  exit() {
    this.state = 'stopped';
    this.startedAt = null;
    this.exitListeners.forEach((listener) => listener());
  }
  /** Stands in for the announcer */
  async broadcast(text: string) {
    this.said.push(text);
  }
}

class FakeSteam {
  installed: string | null = '100';
  latest = '100';
  installedModTimes = new Map<string, number>([['2', 1000]]);
  modTimes = new Map<string, number>([['2', 1000]]);
  fail: Error | null = null;
  checks = 0;
  /** Holds a check until it resolves, as SteamCMD does while it runs something else */
  checkGate: Promise<void> | null = null;
  /** The mod ids of each download ahead of a restart */
  downloads: string[][] = [];
  downloadFail: Error | null = null;
  /** Holds a download until it resolves */
  gate: Promise<void> | null = null;
  /** Mods downloaded since the last start loaded them */
  ahead = new Set<string>();

  installedBuild = () => this.installed;
  installedMods = () => new Map(this.installedModTimes);
  update = async ({ modIds }: UpdateRequest, { signal }: UpdateOptions = {}) => {
    this.downloads.push(modIds);
    // Like SteamCMD: goes on until it is done or aborted.
    await Promise.race([this.gate, new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason)))]);
    if (this.downloadFail) throw this.downloadFail;
    for (const id of modIds) {
      this.installedModTimes.set(id, this.modTimes.get(id)!);
      this.ahead.add(id);
    }
  };
  latestBuild = async () => {
    this.checks++;
    await this.checkGate;
    if (this.fail) throw this.fail;
    return this.latest;
  };
  details = async (ids: string[]) =>
    new Map(ids.flatMap((id) => (this.modTimes.has(id) ? [[id, { title: id === '2' ? 'Sahrani' : `Mod ${id}`, timeUpdated: this.modTimes.get(id)! }] as const] : [])));
  /** What a start with a successful update does */
  install = () => {
    this.installed = this.latest;
    this.installedModTimes = new Map(this.modTimes);
    this.ahead.clear();
  };
}

function setup(settings: Partial<InstanceConfig> = {}, mods: ModRef[] = [{ id: '2', name: 'sahrani' }]) {
  const server = new FakeServer();
  const steam = new FakeSteam();
  const logs: string[] = [];
  const instance: InstanceConfig = { ...DEFAULT_INSTANCE, restart: { ...SETTINGS, times: [] }, ...settings };
  /** Makes reading the settings fail, as an invalid instance.yaml does */
  const config = { invalid: null as Error | null };
  const watcher = new UpdateWatcher({
    steam,
    workshop: steam,
    mods: () => mods,
    downloadedAhead: (mod) => steam.ahead.has(mod.id),
    busy: () => server.busy,
    log: (text) => logs.push(text),
    now: clock,
  });
  const maintenance = new Maintenance({
    server,
    backup: () => BACKUP,
    announcer: server,
    watcher,
    steam,
    settings: () => {
      if (config.invalid) throw config.invalid;
      return instance;
    },
    log: (text) => logs.push(text),
    now: clock,
  });
  const advance = async (count: number) => {
    now = later(now, count);
    await maintenance.tick();
  };
  return { server, steam, watcher, maintenance, logs, instance, config, advance };
}

/** Checks for updates now, as the Check button does, and lets the check finish. */
async function check(maintenance: Maintenance) {
  maintenance.checkUpdates();
  await settle();
}

beforeEach(() => {
  now = at('14:00');
});

describe('UpdateWatcher', () => {
  it('records economy-files once for a new update that ships unloaded economy files', async () => {
    const recorded: { type: string; text: string; data?: Record<string, unknown> }[] = [];
    const steam = new FakeSteam();
    const watcher = new UpdateWatcher({
      steam,
      workshop: steam,
      mods: () => [{ id: '2', name: 'sahrani' }],
      downloadedAhead: () => false,
      busy: () => false,
      economy: { unloaded: (id) => (id === '2' ? ['release/types_custom_items.xml', 'release/cfgspawnabletypes_custom_items.xml'] : []) },
      record: (type, text, data) => recorded.push({ type, text, data }),
      log: () => {},
      now: clock,
    });
    // First check: nothing available yet.
    await watcher.check();
    expect(recorded).toEqual([]);
    // The mod gets a newer download, still unloaded: one event, with the files.
    steam.modTimes.set('2', 2000);
    await watcher.check();
    expect(recorded).toEqual([
      {
        type: 'economy-files',
        text: 'Sahrani update ships 2 new economy files not loaded yet',
        data: { mods: ['2'], files: ['release/types_custom_items.xml', 'release/cfgspawnabletypes_custom_items.xml'] },
      },
    ]);
    // A re-check of the same update stays silent.
    await watcher.check();
    expect(recorded).toHaveLength(1);
    // A newer download reports again.
    steam.modTimes.set('2', 3000);
    await watcher.check();
    expect(recorded).toHaveLength(2);
  });

  it('records economy-files for a first install, worded as shipping not updating', async () => {
    const recorded: { type: string; text: string; data?: Record<string, unknown> }[] = [];
    const steam = new FakeSteam();
    steam.installedModTimes.delete('2');
    const watcher = new UpdateWatcher({
      steam,
      workshop: steam,
      mods: () => [{ id: '2', name: 'sahrani' }],
      downloadedAhead: () => false,
      busy: () => false,
      economy: { unloaded: (id) => (id === '2' ? ['release/types_custom_items.xml'] : []) },
      record: (type, text, data) => recorded.push({ type, text, data }),
      log: () => {},
      now: clock,
    });
    await watcher.check();
    expect(recorded).toEqual([
      {
        type: 'economy-files',
        text: 'Sahrani ships 1 new economy file not loaded yet',
        data: { mods: ['2'], files: ['release/types_custom_items.xml'] },
      },
    ]);
    // A re-check of the same install stays silent.
    await watcher.check();
    expect(recorded).toHaveLength(1);
  });

  it('reports available updates and mods that are not downloaded', async () => {
    const { steam, watcher } = setup({}, [{ id: '2', name: 'sahrani' }, { id: '3', name: 'new', title: 'New mod' }, { id: '4', name: 'gone' }]);
    steam.modTimes.set('3', 500);
    expect(await watcher.check()).toBe(true);
    expect(watcher.state()).toMatchObject({
      checking: false,
      error: null,
      checkedAt: now.toISOString(),
      game: { installed: '100', latest: '100', available: false },
      mods: [
        { id: '2', title: 'Sahrani', available: false },
        { id: '3', title: 'Mod 3', installedAt: null, available: true },
        { id: '4', title: 'gone', latestAt: null, available: false },
      ],
    });

    steam.latest = '101';
    steam.modTimes.set('2', 2000);
    await watcher.check();
    expect(watcher.state().game.available).toBe(true);
    expect(watcher.state().mods[0]).toMatchObject({ available: true, installedAt: new Date(1000_000).toISOString(), latestAt: new Date(2000_000).toISOString() });
  });

  it('has no game update for a server that is not installed: an installation is not an update', async () => {
    const { steam, watcher, logs } = setup();
    steam.installed = null;
    steam.latest = '101';
    await watcher.check();
    expect(watcher.state().game).toEqual({ installed: null, latest: '101', available: false });
    expect(logs).toEqual([]);

    steam.installed = '100';
    await watcher.check();
    expect(watcher.state().game).toEqual({ installed: '100', latest: '101', available: true });
    expect(logs).toEqual(['Update check: game build 100 → 101']);
  });

  it('keeps errors in the state and skips checks while the server is busy', async () => {
    const { steam, watcher, server, logs } = setup();
    steam.fail = new Error('Steam is down');
    await watcher.check();
    expect(watcher.state()).toMatchObject({ error: 'game: Steam is down', mods: [{ id: '2', available: false }] });
    expect(logs).toEqual(['Update check failed: game: Steam is down']);

    server.busy = true;
    steam.fail = null;
    expect(await watcher.check()).toBe(false);
    expect(steam.checks).toBe(1);
    expect(watcher.state().error).toBe('game: Steam is down');
  });

  it('is due shortly after start and then every interval', () => {
    const { watcher } = setup();
    expect(watcher.due(now, 10)).toBe(false);
    expect(watcher.due(later(now, 1), 10)).toBe(true);
  });
});

describe('Maintenance', () => {
  it('plans a restart for an update, warns with the reason and restarts with that update forced', async () => {
    const { steam, server, maintenance, logs, advance } = setup({ updates: { ...DEFAULT_INSTANCE.updates, game: false, mods: true } });
    steam.modTimes.set('2', 2000);
    steam.latest = '101';
    await check(maintenance);
    await settle();
    expect(steam.downloads).toEqual([['2']]);
    // Game updates are off: reported, not planned.
    expect(maintenance.status().restart).toEqual({ at: later(now, 5).toISOString(), reasons: [{ kind: 'mods', mods: [SAHRANI] }] });
    expect(logs).toContain('Restart planned for 14:05: mod update (Sahrani)');

    await maintenance.tick();
    expect(server.said).toEqual(['Restart in 5 min: mod update (Sahrani).']);

    server.onRestart = steam.install;
    await advance(5);
    expect(server.restarts).toEqual([{ reason: 'mod update (Sahrani)', work: BACKUP, update: { game: false, mods: true } }]);
    expect(maintenance.status().restart).toBeNull();
  });

  it('does not plan the same update again after it failed to install, but a newer one', async () => {
    const { steam, server, maintenance, advance, logs } = setup();
    server.players = 0;
    steam.latest = '101';
    await check(maintenance);
    await advance(0); // empty server: right away
    expect(server.restarts).toHaveLength(1);
    await advance(1); // the server is back, Steam still reports build 101

    await check(maintenance);
    expect(maintenance.status().restart).toBeNull();
    expect(maintenance.updates().game).toMatchObject({ available: true, held: 'Update to build 101 did not install' });
    // Logged; the event for a failed update comes from the controller.
    expect(logs).toContain('Update to build 101 did not install');

    steam.latest = '102';
    await check(maintenance);
    expect(maintenance.status().restart?.reasons).toEqual([{ kind: 'game', build: '102' }]);
  });

  it('plans an update again when its restart failed before the server stopped', async () => {
    const { steam, server, maintenance, advance } = setup();
    server.players = 0;
    steam.latest = '101';
    const restart = server.restart.bind(server);
    // The stop fails: the server keeps running as it was.
    server.restart = async (options) => {
      server.restarts.push(options);
      throw new Error('The server did not stop');
    };
    await check(maintenance);
    await advance(0);
    expect(server.restarts).toHaveLength(1);
    expect(maintenance.updates().game.held).toBeNull();

    server.restart = restart;
    await check(maintenance);
    expect(maintenance.status().restart?.reasons).toEqual([{ kind: 'game', build: '101' }]);
  });

  it('plans no restart for a mod that is not downloaded yet, but applies it on request', async () => {
    const { steam, maintenance } = setup({}, [{ id: '2', name: 'sahrani' }, { id: '3', name: 'new' }]);
    steam.modTimes.set('3', 500);
    await check(maintenance);
    expect(maintenance.updates().mods[1]).toMatchObject({ id: '3', installedAt: null, available: true });
    expect(maintenance.status().restart).toBeNull();
    maintenance.applyUpdates();
    expect(maintenance.status().restart?.reasons).toEqual([{ kind: 'mods', mods: [{ id: '3', title: 'Mod 3' }] }]);
    // It is not downloaded ahead: the restart downloads it.
    expect(steam.downloads).toEqual([]);
  });

  it('applies held updates when asked explicitly', async () => {
    const { steam, maintenance } = setup({ updates: { ...DEFAULT_INSTANCE.updates, game: false } });
    steam.latest = '101';
    await check(maintenance);
    expect(maintenance.status().restart).toBeNull();
    maintenance.applyUpdates();
    expect(maintenance.status().restart?.reasons).toEqual([{ kind: 'game', build: '101' }]);
  });

  it('skips the updates of a cancelled plan until a newer one appears', async () => {
    const { steam, server, maintenance, advance } = setup();
    steam.modTimes.set('2', 2000);
    await check(maintenance);
    await settle();
    await advance(1);
    expect(server.said).toHaveLength(1);

    await maintenance.cancel();
    expect(server.said.at(-1)).toBe('Server restart cancelled.');
    await check(maintenance);
    expect(maintenance.status().restart).toBeNull();
    // Downloaded, it simply loads with the next start.
    expect(maintenance.updates().mods[0]).toMatchObject({ downloaded: true, held: 'Skipped until a newer version' });
    await expect(maintenance.cancel()).rejects.toThrow('No restart is planned');

    steam.modTimes.set('2', 3000);
    await check(maintenance);
    await settle();
    expect(maintenance.status().restart).not.toBeNull();
    expect(steam.downloads).toEqual([['2'], ['2']]);
  });

  it('gives a planned restart the backup as its work only when the settings ask for one', async () => {
    const { server, maintenance, advance } = setup({ backup: { ...DEFAULT_INSTANCE.backup, onRestart: false } });
    maintenance.planManual(1);
    await advance(1);
    expect(server.restarts).toEqual([{ reason: 'manual restart', work: undefined, update: { game: true, mods: true } }]);
  });

  it('answers a check by hand at once and plans what it finds once SteamCMD gets to it; refused while an operation runs', async () => {
    const { steam, server, maintenance } = setup();
    steam.latest = '101';
    let open = () => {};
    // SteamCMD is busy with something else, a mod download for instance.
    steam.checkGate = new Promise((resolve) => (open = resolve));
    expect(maintenance.checkUpdates()).toMatchObject({ checking: true, checkedAt: null });
    // A second request joins the check that runs.
    expect(maintenance.checkUpdates()).toMatchObject({ checking: true });
    await settle();
    expect(steam.checks).toBe(1);
    expect(maintenance.status().restart).toBeNull();

    open();
    await settle();
    expect(maintenance.updates()).toMatchObject({ checking: false, checkedAt: now.toISOString(), game: { available: true } });
    expect(maintenance.status().restart?.reasons).toEqual([{ kind: 'game', build: '101' }]);

    server.busy = true;
    expect(() => maintenance.checkUpdates()).toThrow('The server is busy');
    expect(steam.checks).toBe(1);
  });

  it('logs a tick that fails the same way once, and once when it goes through again', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { maintenance, logs, config } = setup();
    config.invalid = new Error('instance.yaml: restart.times.0: Invalid time');
    const stop = maintenance.start();
    try {
      await vi.advanceTimersByTimeAsync(4 * 15_000);
      expect(logs).toEqual(['Maintenance paused: instance.yaml: restart.times.0: Invalid time']);
      config.invalid = null;
      await vi.advanceTimersByTimeAsync(2 * 15_000);
      expect(logs).toEqual(['Maintenance paused: instance.yaml: restart.times.0: Invalid time', 'Maintenance resumed']);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it('plans manual restarts only for a running server, and manual actions drop the plan', async () => {
    const { server, maintenance } = setup();
    expect(maintenance.planManual(10)?.reasons).toEqual([{ kind: 'manual' }] satisfies RestartReason[]);
    await maintenance.act('stop');
    expect(maintenance.status().restart).toBeNull();
    server.state = 'stopped';
    server.startedAt = null;
    expect(() => maintenance.planManual(10)).toThrow('not running');
    // Refused at once, so a caller that does not wait for the operation still hears it.
    server.busy = true;
    expect(() => maintenance.act('start')).toThrow('Another operation is in progress');
  });
});

describe('Mod updates downloaded ahead', () => {
  it('downloads while the game runs, then plans one restart for the game and the mods', async () => {
    const { steam, server, maintenance, logs, advance } = setup();
    steam.modTimes.set('2', 2000);
    steam.latest = '101';
    let open = () => {};
    steam.gate = new Promise((resolve) => (open = resolve));

    await check(maintenance);
    await advance(10);
    expect(steam.downloads).toEqual([['2']]);
    expect(maintenance.updates()).toMatchObject({ downloading: true, mods: [{ available: true, downloaded: false }] });
    expect(maintenance.status().restart).toBeNull();
    expect(server.restarts).toEqual([]);
    expect(server.said).toEqual([]);

    open();
    await settle();
    expect(maintenance.updates()).toMatchObject({ downloading: false, mods: [{ available: true, downloaded: true }] });
    expect(maintenance.status().restart).toEqual({
      at: later(now, 5).toISOString(),
      reasons: [{ kind: 'game', build: '101' }, { kind: 'mods', mods: [SAHRANI] }],
    });
    expect(logs).toEqual(
      expect.arrayContaining([
        'Downloading mod updates ahead of the restart: Sahrani',
        'Mod updates downloaded: Sahrani',
        'Restart planned for 14:15: game update, mod update (Sahrani)',
      ]),
    );

    // The restart loads them; nothing is left.
    server.onRestart = steam.install;
    await advance(5);
    expect(server.restarts).toHaveLength(1);
    await advance(1);
    expect(maintenance.updates().mods[0]).toMatchObject({ available: false, downloaded: false, held: null });
  });

  it('holds a restart that falls due while a download runs until the download is done', async () => {
    const { steam, server, maintenance, advance } = setup();
    steam.modTimes.set('2', 2000);
    let open = () => {};
    steam.gate = new Promise((resolve) => (open = resolve));
    await check(maintenance);
    maintenance.planManual(1);
    await advance(2);
    expect(server.restarts).toEqual([]);

    open();
    await settle();
    await advance(0);
    expect(server.restarts).toHaveLength(1);
    expect(steam.downloads).toEqual([['2']]);
  });

  it('aborts a download for a manual operation, which is no failed update: the next check picks it up again', async () => {
    const { steam, server, maintenance, logs } = setup();
    steam.modTimes.set('2', 2000);
    // A download that would go on for an hour.
    steam.gate = new Promise(() => {});
    await check(maintenance);
    maintenance.planManual(10);
    expect(maintenance.updates().downloading).toBe(true);

    // The restart does not wait for SteamCMD with the game down, and the plan is dropped as always.
    await maintenance.act('restart');
    // The Restart button takes no backup.
    expect(server.restarts).toEqual([{ reason: 'manual restart' }]);
    expect(maintenance.updates().downloading).toBe(false);
    await settle();
    expect(logs).toContain('Mod update download ended for a manual operation: Sahrani');
    expect(logs.filter((text) => text.includes('failed') || text.includes('did not install'))).toEqual([]);
    expect(maintenance.status().restart).toBeNull();
    expect(maintenance.updates().mods[0]).toMatchObject({ available: true, downloaded: false, held: null });

    steam.gate = null;
    await check(maintenance);
    await settle();
    expect(steam.downloads).toEqual([['2'], ['2']]);
    expect(maintenance.status().restart?.reasons).toEqual([{ kind: 'mods', mods: [SAHRANI] }]);
  });

  it('ends a download when the game goes down on its own, so that the start after it does not wait for SteamCMD', async () => {
    const { steam, server, maintenance, logs } = setup();
    steam.modTimes.set('2', 2000);
    steam.gate = new Promise(() => {});
    await check(maintenance);
    expect(maintenance.updates().downloading).toBe(true);

    server.exit();
    expect(maintenance.updates().downloading).toBe(false);
    await settle();
    expect(logs).toContain('Mod update download ended because the server went down: Sahrani');
    expect(logs.filter((text) => text.includes('failed'))).toEqual([]);
    expect(maintenance.status().restart).toBeNull();
    expect(maintenance.updates().mods[0]).toMatchObject({ available: true, downloaded: false });
  });

  it('aborts a download for every manual operation that runs, not for one that is refused', async () => {
    const { steam, server, maintenance } = setup();
    steam.modTimes.set('2', 2000);
    steam.gate = new Promise(() => {});
    await check(maintenance);
    let ran = false;
    await maintenance.manual(async () => void (ran = true));
    expect(ran).toBe(true);
    expect(maintenance.updates().downloading).toBe(false);

    await check(maintenance);
    expect(maintenance.updates().downloading).toBe(true);
    const plan = maintenance.planManual(10);
    server.busy = true;
    expect(() => maintenance.manual(async () => {})).toThrow('Another operation is in progress');
    expect(maintenance.updates().downloading).toBe(true);
    expect(maintenance.status().restart).toEqual(plan);
  });

  it('downloads the updates that turn up during a download before the restart as well', async () => {
    const { steam, maintenance } = setup({}, [{ id: '2', name: 'sahrani' }, { id: '3', name: 'other' }]);
    steam.installedModTimes.set('3', 1000);
    steam.modTimes.set('3', 1000);
    steam.modTimes.set('2', 2000);
    let open = () => {};
    steam.gate = new Promise((resolve) => (open = resolve));
    await check(maintenance);
    steam.modTimes.set('3', 2000);
    await check(maintenance);

    open();
    await settle();
    expect(steam.downloads).toEqual([['2'], ['3']]);
    expect(maintenance.status().restart?.reasons).toEqual([{ kind: 'mods', mods: [SAHRANI, { id: '3', title: 'Mod 3' }] }]);
  });

  it('requests a game update alone at once', async () => {
    const { steam, maintenance } = setup();
    steam.latest = '101';
    await check(maintenance);
    expect(maintenance.status().restart?.reasons).toEqual([{ kind: 'game', build: '101' }]);
    expect(steam.downloads).toEqual([]);
  });

  it('plans the restart also when the download failed', async () => {
    const { steam, maintenance, logs } = setup();
    steam.modTimes.set('2', 2000);
    steam.downloadFail = new Error('Mod download failed: 2');
    await check(maintenance);
    await settle();
    expect(logs).toContain('Mod update download failed, the restart tries again: Mod download failed: 2');
    expect(maintenance.status().restart?.reasons).toEqual([{ kind: 'mods', mods: [SAHRANI] }]);
    expect(maintenance.updates()).toMatchObject({ downloading: false, mods: [{ available: true, downloaded: false }] });
  });

  it('downloads once, and repeated checks neither download again nor move the plan', async () => {
    const { steam, maintenance, advance } = setup();
    steam.modTimes.set('2', 2000);
    let open = () => {};
    steam.gate = new Promise((resolve) => (open = resolve));
    await check(maintenance);
    await check(maintenance);
    open();
    await settle();
    expect(steam.downloads).toEqual([['2']]);
    const plan = maintenance.status().restart;
    expect(plan?.at).toBe(later(now, 5).toISOString());

    await advance(2);
    await check(maintenance);
    await settle();
    expect(steam.downloads).toEqual([['2']]);
    expect(maintenance.status().restart).toEqual(plan);
  });

  it('keeps a downloaded mod available after a manager restart and plans its restart right away', async () => {
    const { steam, server, maintenance } = setup();
    // Downloaded before the manager restarted, while the game went on with the files of its start.
    steam.modTimes.set('2', 2000);
    steam.installedModTimes.set('2', 2000);
    steam.ahead.add('2');
    await check(maintenance);
    expect(maintenance.updates().mods[0]).toMatchObject({ available: true, downloaded: true });
    expect(maintenance.status().restart?.reasons).toEqual([{ kind: 'mods', mods: [SAHRANI] }]);
    expect(steam.downloads).toEqual([]);

    // Once a start has loaded it, it is up to date.
    steam.ahead.clear();
    server.startedAt = at('13:00').toISOString();
    await check(maintenance);
    expect(maintenance.updates().mods[0]).toMatchObject({ available: false, downloaded: false });
  });
});
