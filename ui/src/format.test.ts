import { describe, expect, it } from 'vitest';
import { byDay, formatDate, formatTimeLeft } from './format';

describe('formatTimeLeft', () => {
  it('counts minutes, hours and days, and no end as permanent', () => {
    expect(formatTimeLeft(null)).toBe('Permanent');
    expect(formatTimeLeft(0)).toBe('0 min');
    expect(formatTimeLeft(59)).toBe('59 min');
    expect(formatTimeLeft(60)).toBe('1 h 0 min');
    expect(formatTimeLeft(5 * 60 + 30)).toBe('5 h 30 min');
    expect(formatTimeLeft(24 * 60 - 1)).toBe('23 h 59 min');
    expect(formatTimeLeft(24 * 60)).toBe('1 d 0 h');
    expect(formatTimeLeft(3 * 24 * 60 + 4 * 60 + 59)).toBe('3 d 4 h');
  });
});

describe('byDay', () => {
  // Local times, so the days do not depend on the time zone the tests run in.
  const now = new Date(2026, 11, 2, 15, 0);
  const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 30).toISOString();

  it('splits items in their order into runs of the same local day', () => {
    const items = [{ at: at(2, 14) }, { at: at(2, 0) }, { at: at(1, 23) }, { at: at(1, 1) }, { at: new Date(2026, 10, 28, 9).toISOString() }];
    expect(byDay(items, now)).toEqual([
      { day: 'Today', items: [items[0], items[1]] },
      { day: 'Yesterday', items: [items[2], items[3]] },
      { day: formatDate(items[4]!.at), items: [items[4]] },
    ]);
  });

  it('starts a new run when a day comes back after another one', () => {
    const items = [{ at: at(2, 10) }, { at: at(1, 10) }, { at: at(2, 9) }];
    expect(byDay(items, now).map((run) => run.day)).toEqual(['Today', 'Yesterday', 'Today']);
  });

  it('gives no runs for no items', () => {
    expect(byDay([], now)).toEqual([]);
  });
});
