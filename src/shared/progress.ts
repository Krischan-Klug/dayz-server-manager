// The progress of an operation as numbers and text, the same wherever the UI shows it.
import { formatBytes } from './format.js';
import type { Progress } from './types.js';

/**
 * How much is done, from 0 to 1, or null when the progress does not say: then there is no number
 * to show. In a series, each item counts the same and the percentage is that of the current item.
 */
export function fractionOf({ series, percent }: Progress): number | null {
  const part = percent === undefined ? null : Math.min(Math.max(percent, 0), 100) / 100;
  if (!series) return part;
  if (series.count <= 0) return null;
  return Math.min((series.index - 1 + (part ?? 0)) / series.count, 1);
}

/** "45 %", "45 % · 1.2 GB of 5.8 GB", or null without a percentage or sizes. */
export function measureOf({ percent, bytes }: Progress): string | null {
  const parts = [
    ...(percent === undefined ? [] : [`${Math.floor(percent)} %`]),
    ...(bytes ? [`${formatBytes(bytes.done)} of ${formatBytes(bytes.total)}`] : []),
  ];
  return parts.length > 0 ? parts.join(' · ') : null;
}
