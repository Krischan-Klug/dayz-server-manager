import { useState } from 'react';
import { formatBytes } from '../../../../src/shared/format';
import type { DiskSpace, MetricRange, MetricSample } from '../../../../src/shared/types';
import { api } from '../../api';
import { useLoad } from '../../async';
import { Chart } from '../../Chart';
import { Badge, Card, Chip, Loaded } from '../../components';
import { formatTime, formatWeekdayTime } from '../../format';
import { ChartIcon } from '../../icons';
import { useStatusOf } from '../../status';

const RANGES: { id: MetricRange; label: string }[] = [
  { id: '1h', label: '1 h' },
  { id: '24h', label: '24 h' },
  { id: '7d', label: '7 d' },
];
const REFRESH_MS = 60_000;
const GB = 1024 ** 3;

const wholeGigabytes = (bytes: number) => `${Math.round(bytes / GB)} GB`;
const percent = (value: number) => `${Math.round(value)} %`;

/** The smallest of 1, 2 and 5 times a power of ten that holds `value`. */
function niceCeiling(value: number): number {
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 5, 10].map((step) => step * power).find((candidate) => candidate >= value)!;
}

/**
 * Players, CPU load and memory of the game over the chosen range, and the used space of the data
 * volume. Loads its own data, every minute while the page is visible.
 */
export function PerformanceCard() {
  const [range, setRange] = useState<MetricRange>('1h');
  const metrics = useLoad(() => api.metrics(range), { every: REFRESH_MS, key: range });
  const maxPlayers = useStatusOf(({ status }) => status?.maxPlayers);
  const formatPoint = range === '7d' ? formatWeekdayTime : formatTime;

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
      <Loaded state={metrics}>
        {({ samples, memoryTotal, disk }) => {
          const series = (pick: (sample: MetricSample) => number | null) => samples.map((sample) => ({ at: sample.at, value: pick(sample) }));
          const highest = (pick: (sample: MetricSample) => number | null) => Math.max(0, ...samples.map((sample) => pick(sample) ?? 0));
          return (
            <>
              <div className="charts">
                <Chart
                  label="Players"
                  points={series((sample) => sample.players)}
                  max={maxPlayers ?? Math.max(1, highest((sample) => sample.players))}
                  formatValue={String}
                  formatTime={formatPoint}
                />
                <Chart
                  label="CPU"
                  points={series((sample) => sample.cpu)}
                  // Percent of one core; at least one whole core, so idle noise stays small.
                  max={niceCeiling(Math.max(100, highest((sample) => sample.cpu)))}
                  formatValue={percent}
                  formatTime={formatPoint}
                />
                <Chart
                  label="Memory"
                  points={series((sample) => sample.memory)}
                  max={memoryTotal ?? Math.max(GB, highest((sample) => sample.memory))}
                  formatValue={formatBytes}
                  formatTime={formatPoint}
                />
              </div>
              <DiskMeter disk={disk} />
            </>
          );
        }}
      </Loaded>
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
