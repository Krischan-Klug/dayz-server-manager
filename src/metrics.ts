import fs from 'node:fs';
import type { RecordEvent } from './events.js';
import { JsonLinesFile } from './jsonlines.js';
import type { Runner } from './server/runner.js';
import { formatBytes, messageOf } from './shared/format.js';
import type { DiskSpace, MetricRange, Metrics as MetricsView, MetricSample } from './shared/types.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const KEEP_MS = 7 * DAY;
/** Each range in buckets of equal length: one sample each for the hour, fewer than 300 points for the others. */
const RANGES: Record<MetricRange, { ms: number; buckets: number }> = {
  '1h': { ms: 60 * MINUTE, buckets: 60 },
  '24h': { ms: DAY, buckets: 288 },
  '7d': { ms: 7 * DAY, buckets: 288 },
};
/** Space is low from this share of the volume used: the Overview warns and `disk-low` is recorded. */
const LOW_USED_SHARE = 0.9;

type Space = Pick<DiskSpace, 'free' | 'total'>;

function statfs(dir: string): Space {
  const { bavail, blocks, bsize } = fs.statfsSync(dir);
  return { free: bavail * bsize, total: blocks * bsize };
}

const present = (values: (number | null)[]) => values.filter((value): value is number => value !== null);

function average(values: (number | null)[], digits: number): number | null {
  const known = present(values);
  if (known.length === 0) return null;
  const factor = 10 ** digits;
  return Math.round((known.reduce((sum, value) => sum + value, 0) / known.length) * factor) / factor;
}

function maximum(values: (number | null)[]): number | null {
  const known = present(values);
  return known.length === 0 ? null : Math.max(...known);
}

export interface MetricsOptions {
  /** The samples, JSON lines */
  file: string;
  /** The data volume, whose free space is watched */
  dataDir: string;
  runner: Pick<Runner, 'stats'>;
  /** Players online, null while unknown: the server is down or RCon is not connected */
  players: () => number | null;
  record: RecordEvent;
  log: (text: string) => void;
  /** For tests */
  now?: () => number;
  /** For tests: the free and total bytes of a folder's volume */
  space?: (dir: string) => Space;
}

/**
 * The server's load over time: one sample a minute of the players, the game's CPU load and its
 * memory, kept for seven days in a JSON lines file. Also watches the free space of the data volume
 * and records one `disk-low` event each time it runs low.
 */
export class Metrics {
  private samples: MetricSample[];
  private readonly store: JsonLinesFile<MetricSample>;
  /** The memory limit the runner reported last */
  private memoryTotal: number | null = null;
  private diskLow = false;
  private readonly now: () => number;

  constructor(private readonly options: MetricsOptions) {
    this.now = options.now ?? Date.now;
    this.store = new JsonLinesFile(options.file, (message) => options.log(`Metrics could not be written: ${message}`));
    const since = this.now() - KEEP_MS;
    this.samples = this.store.read((value) => (Date.parse((value as MetricSample).at) >= since ? (value as MetricSample) : null));
  }

  /** Samples now and then at the start of every minute, so each minute holds one sample. Returns what stops it. */
  start(): () => void {
    let timer: NodeJS.Timeout;
    const next = () => {
      timer = setTimeout(() => void this.sample().finally(next), MINUTE - (this.now() % MINUTE));
    };
    void this.sample();
    next();
    return () => clearTimeout(timer);
  }

  /** Takes one sample and checks the disk. Never throws. */
  async sample(): Promise<void> {
    const stats = await this.options.runner.stats().catch(() => null);
    if (stats) this.memoryTotal = stats.memoryTotal;
    const now = this.now();
    const sample: MetricSample = {
      at: new Date(now).toISOString(),
      players: this.options.players(),
      cpu: stats?.cpu ?? null,
      memory: stats?.memory ?? null,
    };
    const since = now - KEEP_MS;
    this.samples = [...this.samples.filter((kept) => Date.parse(kept.at) >= since), sample];
    this.store.append(sample, this.samples);
    try {
      const { low, free, total } = this.disk();
      // Only here, never from a request: the event is the manager's own and names nobody.
      if (low && !this.diskLow) this.options.record('disk-low', `Low disk space: ${formatBytes(free)} free of ${formatBytes(total)}`);
      this.diskLow = low;
    } catch (error) {
      this.options.log(`Free disk space unknown: ${messageOf(error)}`);
    }
  }

  /** The range in buckets, oldest first: players at their highest, CPU and memory on average, null where nothing was measured. */
  query(range: MetricRange): MetricsView {
    const { ms, buckets } = RANGES[range];
    const size = ms / buckets;
    // Buckets keep their bounds between requests; the last one holds the current minute.
    const end = (Math.floor(this.now() / size) + 1) * size;
    const start = end - ms;
    const groups = Array.from({ length: buckets }, (): MetricSample[] => []);
    for (const sample of this.samples) {
      groups[Math.floor((Date.parse(sample.at) - start) / size)]?.push(sample);
    }
    return {
      samples: groups.map((group, index) => ({
        at: new Date(start + index * size).toISOString(),
        players: maximum(group.map((sample) => sample.players)),
        cpu: average(group.map((sample) => sample.cpu), 1),
        memory: average(group.map((sample) => sample.memory), 0),
      })),
      disk: this.disk(),
      memoryTotal: this.memoryTotal,
    };
  }

  /** The data volume's space, read fresh. */
  disk(): DiskSpace {
    const { free, total } = (this.options.space ?? statfs)(this.options.dataDir);
    return { free, total, low: total > 0 && total - free >= total * LOW_USED_SHARE };
  }
}
