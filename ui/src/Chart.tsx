import { useState, type PointerEvent } from 'react';
import './Chart.css';

interface ChartPoint {
  at: string;
  /** Null where nothing was measured: the line has a gap there */
  value: number | null;
}

interface ChartProps {
  label: string;
  /** Evenly spaced, oldest first */
  points: ChartPoint[];
  /** The top of the scale, which starts at 0 */
  max: number;
  formatValue: (value: number) => string;
  formatTime: (iso: string) => string;
}

/** Drawing units; the plot stretches to its box, the line keeps its width. */
const WIDTH = 300;
const HEIGHT = 100;

/** The line and the area below it, each run of measured values a part of its own. */
function paths(points: ChartPoint[], max: number): { line: string; area: string } {
  const x = (index: number) => (points.length > 1 ? (index / (points.length - 1)) * WIDTH : WIDTH / 2);
  const y = (value: number) => HEIGHT - Math.min(Math.max(value / max, 0), 1) * HEIGHT;
  let line = '';
  let area = '';
  /** Indexes of the measured points since the last gap */
  let run: number[] = [];
  const close = () => {
    if (run.length === 0) return;
    const coordinates = run.map((index) => `${x(index).toFixed(1)},${y(points[index]!.value!).toFixed(1)}`).join('L');
    // A single value between gaps shows as a dot: a line of no length with round caps.
    line += run.length === 1 ? `M${coordinates}L${coordinates}` : `M${coordinates}`;
    area += `M${x(run[0]!).toFixed(1)},${HEIGHT}L${coordinates}L${x(run.at(-1)!).toFixed(1)},${HEIGHT}Z`;
    run = [];
  };
  points.forEach((point, index) => {
    if (point.value === null) close();
    else run.push(index);
  });
  close();
  return { line, area };
}

/**
 * One series as a thin line over a faint area, with its current value, the top of its scale, the
 * first and last time, and a crosshair with time and value on hover.
 */
export function Chart({ label, points, max, formatValue, formatTime }: ChartProps) {
  const [hover, setHover] = useState<number>();
  const { line, area } = paths(points, max);
  const current = points.at(-1)?.value ?? null;
  const measured = points.flatMap((point) => (point.value === null ? [] : [point.value]));
  const first = points[0];
  const last = points.at(-1);
  const summary =
    measured.length === 0 || !first || !last
      ? `${label}: no data`
      : `${label} from ${formatTime(first.at)} to ${formatTime(last.at)}: now ${current === null ? 'not measured' : formatValue(current)}, highest ${formatValue(Math.max(...measured))}`;

  const track = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const ratio = Math.min(Math.max((event.clientX - box.left) / box.width, 0), 1);
    setHover(Math.round(ratio * (points.length - 1)));
  };

  const hovered = hover === undefined ? undefined : points[hover];
  const position = hover === undefined || points.length < 2 ? 0 : hover / (points.length - 1);

  return (
    <figure className="chart" role="img" aria-label={summary}>
      <figcaption className="chart-head">
        <span className="hint">{label}</span>
        <strong className="chart-value">{current === null ? '–' : formatValue(current)}</strong>
      </figcaption>
      <div className="chart-plot" onPointerMove={track} onPointerLeave={() => setHover(undefined)}>
        <span className="chart-max">{formatValue(max)}</span>
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
          <line className="chart-base" x1={0} x2={WIDTH} y1={HEIGHT} y2={HEIGHT} vectorEffect="non-scaling-stroke" />
          <line className="chart-base" x1={0} x2={WIDTH} y1={0} y2={0} vectorEffect="non-scaling-stroke" />
          <path className="chart-area" d={area} />
          <path className="chart-line" d={line} vectorEffect="non-scaling-stroke" />
          {hovered && <line className="chart-cross" x1={position * WIDTH} x2={position * WIDTH} y1={0} y2={HEIGHT} vectorEffect="non-scaling-stroke" />}
        </svg>
        {hovered && (
          // Moves from left-aligned to right-aligned across the plot, so it never leaves it.
          <div className="chart-tip" style={{ left: `${position * 100}%`, translate: `${-position * 100}% 0` }}>
            <time dateTime={hovered.at}>{formatTime(hovered.at)}</time>
            <strong>{hovered.value === null ? '–' : formatValue(hovered.value)}</strong>
          </div>
        )}
      </div>
      {first && last && (
        <div className="chart-axis">
          <time dateTime={first.at}>{formatTime(first.at)}</time>
          <time dateTime={last.at}>{formatTime(last.at)}</time>
        </div>
      )}
    </figure>
  );
}
