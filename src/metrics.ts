import fs from 'node:fs';
import { writeAtomic } from './atomic.js';
import { messageOf } from './errors.js';
import type { RecordEvent } from './events.js';
import type { HostStats, ProcessHost } from './server/host.js';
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

const gigabytes = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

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
  host: Pick<ProcessHost, 'stats'>;
  /** Players online, null while the server is stopped */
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
 * memory, kept for seven days in a JSON lines file that is compacted once a day. Also watches the
 * free space of the data volume and records one `disk-low` event each time it runs low.
 */
export class Metrics {
  private samples: MetricSample[];
  /** What the host reported last */
  private host: Pick<HostStats, 'cores' | 'memoryTotal'> | null = null;
  private diskLow = false;
  /** The file is rewritten without old samples once a day, the first time right away. */
  private compactedAt = -Infinity;
  /** Whether the last write failed, so a lasting failure is logged only once */
  private failing = false;
  private timer?: NodeJS.Timeout;
  private readonly now: () => number;

  constructor(private readonly options: MetricsOptions) {
    this.now = options.now ?? Date.now;
    const since = this.now() - KEEP_MS;
    this.samples = fs.existsSync(options.file)
      ? fs
          .readFileSync(options.file, 'utf8')
          .split('\n')
          .flatMap((line) => {
            try {
              const sample = line.trim() ? (JSON.parse(line) as MetricSample) : null;
              return sample && Date.parse(sample.at) >= since ? [sample] : [];
            } catch {
              return [];
            }
          })
      : [];
  }

  /** Samples now and then at the start of every minute, so each minute holds one sample. */
  start(): void {
    const next = () => {
      this.timer = setTimeout(() => void this.sample().finally(next), MINUTE - (this.now() % MINUTE));
    };
    void this.sample();
    next();
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  /** Takes one sample and checks the disk. Never throws. */
  async sample(): Promise<void> {
    const stats = await this.options.host.stats().catch(() => null);
    if (stats) this.host = { cores: stats.cores, memoryTotal: stats.memoryTotal };
    const now = this.now();
    const sample: MetricSample = {
      at: new Date(now).toISOString(),
      players: this.options.players(),
      cpu: stats?.cpu ?? null,
      memory: stats?.memory ?? null,
    };
    const since = now - KEEP_MS;
    this.samples = [...this.samples.filter((kept) => Date.parse(kept.at) >= since), sample];
    this.write(sample, now);
    try {
      this.disk();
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
      memoryTotal: this.host?.memoryTotal ?? null,
      cores: this.host?.cores ?? null,
    };
  }

  /** The data volume's space, read fresh. Records `disk-low` once when it runs low, again only after it recovered. */
  disk(): DiskSpace {
    const { free, total } = (this.options.space ?? statfs)(this.options.dataDir);
    const low = total > 0 && total - free >= total * LOW_USED_SHARE;
    if (low && !this.diskLow) this.options.record('disk-low', `Low disk space: ${gigabytes(free)} free of ${gigabytes(total)}`);
    this.diskLow = low;
    return { free, total, low };
  }

  /** Appends the sample, or writes the file whole once a day and after a failed write. */
  private write(sample: MetricSample, now: number): void {
    try {
      if (this.failing || now - this.compactedAt >= DAY) {
        writeAtomic(this.options.file, this.samples.map((kept) => `${JSON.stringify(kept)}\n`).join(''));
        this.compactedAt = now;
      } else {
        fs.appendFileSync(this.options.file, `${JSON.stringify(sample)}\n`);
      }
      this.failing = false;
    } catch (error) {
      if (!this.failing) this.options.log(`Metrics could not be written: ${messageOf(error)}`);
      this.failing = true;
    }
  }
}
