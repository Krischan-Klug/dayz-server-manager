import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Metrics, type MetricsOptions } from './metrics.js';
import type { HostStats } from './server/host.js';

const MINUTE = 60_000;
const GB = 1024 ** 3;
/** A whole hour, so the buckets of each range start at the hour too */
const T0 = Date.parse('2026-12-01T10:00:00.000Z');

/** Metrics on a temp file, with a clock, a host, players and a disk the test sets. */
function setup(file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dzm-')), 'metrics.jsonl')) {
  const state = {
    now: T0,
    stats: { cpu: 50, memory: 2 * GB, cores: 4, memoryTotal: 16 * GB } as HostStats | null,
    players: 3 as number | null,
    space: { free: 50 * GB, total: 100 * GB },
  };
  const events: string[] = [];
  const options: MetricsOptions = {
    file,
    dataDir: path.dirname(file),
    host: { stats: async () => (state.stats ? state.stats : Promise.reject(new Error('unreachable'))) },
    players: () => state.players,
    record: (type, text) => events.push(`${type}: ${text}`),
    log: () => {},
    now: () => state.now,
    space: () => state.space,
  };
  return { file, state, events, metrics: new Metrics(options), reopen: () => new Metrics(options) };
}

/** Takes a sample every minute for `minutes` minutes, starting at the current time. */
async function run(metrics: Metrics, state: { now: number }, minutes: number) {
  for (let minute = 0; minute < minutes; minute++) {
    await metrics.sample();
    state.now += MINUTE;
  }
}

describe('Metrics', () => {
  it('keeps a sample a minute and shows the last hour minute by minute, with gaps while the server was stopped', async () => {
    const { metrics, state } = setup();
    await run(metrics, state, 30);
    state.stats = { cpu: null, memory: null, cores: 4, memoryTotal: 16 * GB };
    state.players = null;
    await run(metrics, state, 10);
    state.now -= MINUTE;

    const view = metrics.query('1h');
    expect(view.samples).toHaveLength(60);
    expect(view.samples.at(-1)).toEqual({ at: new Date(T0 + 39 * MINUTE).toISOString(), players: null, cpu: null, memory: null });
    expect(view.samples.at(-11)).toEqual({ at: new Date(T0 + 29 * MINUTE).toISOString(), players: 3, cpu: 50, memory: 2 * GB });
    // Before the first sample there is nothing.
    expect(view.samples[0]).toMatchObject({ players: null, cpu: null });
    expect(view).toMatchObject({ cores: 4, memoryTotal: 16 * GB, disk: { free: 50 * GB, total: 100 * GB, low: false } });
  });

  it('thins longer ranges to buckets: the most players and the average load', async () => {
    const { metrics, state } = setup();
    for (const [players, cpu] of [[1, 10], [5, 30], [2, 20], [0, 40], [1, 50]] as const) {
      state.players = players;
      state.stats = { cpu, memory: GB, cores: 4, memoryTotal: 16 * GB };
      await run(metrics, state, 1);
    }
    state.now -= MINUTE;

    const day = metrics.query('24h');
    expect(day.samples).toHaveLength(288);
    // Buckets of five minutes: all five samples share the last one.
    expect(day.samples.at(-1)).toEqual({ at: new Date(T0).toISOString(), players: 5, cpu: 30, memory: GB });
    expect(metrics.query('7d').samples).toHaveLength(288);
  });

  it('keeps seven days in its file and compacts it once a day', async () => {
    const { file, state, metrics, reopen } = setup();
    await run(metrics, state, 3);
    expect(reopen().query('1h').samples.filter((sample) => sample.cpu !== null)).toHaveLength(3);
    expect(fs.readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(3);

    // Eight days later the old samples are no longer loaded, and the next compaction drops them from the file.
    state.now += 8 * 24 * 60 * MINUTE;
    const later = reopen();
    expect(later.query('7d').samples.every((sample) => sample.cpu === null)).toBe(true);
    await later.sample();
    expect(fs.readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(1);
    await run(later, state, 2);
    expect(fs.readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(3);
  });

  it('records the disk running low once, and again only after it recovered', async () => {
    const { metrics, state, events } = setup();
    // On a volume of 100 GB, low means less than 5 GB free; on one of 20 GB, less than 2 GB.
    state.space = { free: 6 * GB, total: 100 * GB };
    await metrics.sample();
    state.space = { free: 4.5 * GB, total: 100 * GB };
    await metrics.sample();
    await metrics.sample();
    expect(metrics.disk()).toEqual({ free: 4.5 * GB, total: 100 * GB, low: true });
    state.space = { free: 5 * GB, total: 100 * GB };
    await metrics.sample();
    state.space = { free: 1.5 * GB, total: 20 * GB };
    await metrics.sample();
    expect(events).toEqual(['disk-low: Low disk space: 4.5 GB free of 100.0 GB', 'disk-low: Low disk space: 1.5 GB free of 20.0 GB']);
  });

  it('samples without a reachable host', async () => {
    const { metrics, state } = setup();
    state.stats = null;
    await metrics.sample();
    expect(metrics.query('1h')).toMatchObject({ cores: null, memoryTotal: null });
    expect(metrics.query('1h').samples.at(-1)).toMatchObject({ players: 3, cpu: null, memory: null });
  });
});
