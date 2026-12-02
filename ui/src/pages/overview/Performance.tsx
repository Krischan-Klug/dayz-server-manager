import { useEffect, useState } from 'react';
import type { DiskSpace, MetricRange, MetricSample } from '../../../../src/shared/types';
import { api } from '../../api';
import { Chart } from '../../Chart';
import { Badge, Card, Chip, Loading, RetryBanner } from '../../components';
import { useLoad, useStatusOf } from '../../hooks';
import { ChartIcon } from '../../icons';

const RANGES: { id: MetricRange; label: string }[] = [
  { id: '1h', label: '1 h' },
  { id: '24h', label: '24 h' },
  { id: '7d', label: '7 d' },
];
const REFRESH_MS = 60_000;
const GB = 1024 ** 3;

const gigabytes = (bytes: number) => `${(bytes / GB).toFixed(1)} GB`;
const wholeGigabytes = (bytes: number) => `${Math.round(bytes / GB)} GB`;
const percent = (value: number) => `${Math.round(value)} %`;

/** The smallest of 1, 2 and 5 times a power of ten that holds `value`. */
function niceCeiling(value: number): number {
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 5, 10].map((step) => step * power).find((candidate) => candidate >= value)!;
}

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const dayAndClock = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });

/**
 * Players, CPU load and memory of the game over the chosen range, and the used space of the data
 * volume. Loads its own data, every minute while the page is visible.
 */
export function PerformanceCard() {
  const [range, setRange] = useState<MetricRange>('1h');
  const { data, error, reload } = useLoad(() => api.metrics(range), undefined, range);
  const maxPlayers = useStatusOf(({ status }) => status?.maxPlayers);

  useEffect(() => {
    const refresh = () => {
      if (!document.hidden) void reload();
    };
    const timer = setInterval(refresh, REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [reload]);

  const series = (pick: (sample: MetricSample) => number | null) => data?.samples.map((sample) => ({ at: sample.at, value: pick(sample) })) ?? [];
  const highest = (pick: (sample: MetricSample) => number | null) => Math.max(0, ...(data?.samples.map((sample) => pick(sample) ?? 0) ?? []));
  const formatTime = (iso: string) => (range === '7d' ? dayAndClock : clock).format(new Date(iso));

  return (
    <Card
      title="Performance"
      icon={ChartIcon}
      actions={
        <div className="chips" role="group" aria-label="Time range">
          {RANGES.map(({ id, label }) => (
            <Chip key={id} on={id === range} onClick={() => setRange(id)}>
              {label}
            </Chip>
          ))}
        </div>
      }
    >
      {error && <RetryBanner error={error} onRetry={() => void reload()} />}
      {!data ? (
        !error && <Loading />
      ) : (
        <>
          <div className="charts">
            <Chart
              label="Players"
              points={series((sample) => sample.players)}
              max={maxPlayers ?? Math.max(1, highest((sample) => sample.players))}
              formatValue={String}
              formatTime={formatTime}
            />
            <Chart
              label="CPU"
              points={series((sample) => sample.cpu)}
              // Percent of one core; at least one whole core, so idle noise stays small.
              max={niceCeiling(Math.max(100, highest((sample) => sample.cpu)))}
              formatValue={percent}
              formatTime={formatTime}
            />
            <Chart
              label="Memory"
              points={series((sample) => sample.memory)}
              max={data.memoryTotal ?? Math.max(GB, highest((sample) => sample.memory))}
              formatValue={gigabytes}
              formatTime={formatTime}
            />
          </div>
          <DiskMeter disk={data.disk} />
        </>
      )}
    </Card>
  );
}

/** Used space of the data volume, in the warning colour once it is low. */
function DiskMeter({ disk }: { disk: DiskSpace }) {
  const used = disk.total - disk.free;
  const text = `${wholeGigabytes(used)} of ${wholeGigabytes(disk.total)}`;
  return (
    <div className={`meter ${disk.low ? 'tone-warn low' : ''}`}>
      <div className="meter-head">
        <span className="hint">Disk</span>
        <span className="row">
          <span className={disk.low ? 'warn-text' : undefined}>{text}</span>
          {disk.low && <Badge tone="warn">Almost full</Badge>}
        </span>
      </div>
      <div
        className="meter-bar"
        role="meter"
        aria-label="Disk space used"
        aria-valuemin={0}
        aria-valuemax={disk.total}
        aria-valuenow={used}
        aria-valuetext={text}
      >
        <span style={{ width: `${disk.total > 0 ? (used / disk.total) * 100 : 0}%` }} />
      </div>
    </div>
  );
}
