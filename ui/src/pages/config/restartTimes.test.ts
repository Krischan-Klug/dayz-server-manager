import { describe, expect, it } from 'vitest';
import { nextTime, timesProblem } from './restartTimes';

describe('timesProblem', () => {
  it('accepts no times and distinct times', () => {
    expect(timesProblem([])).toBeUndefined();
    expect(timesProblem(['04:00', '16:00'])).toBeUndefined();
  });

  it('wants a time in every row, and marks the empty ones', () => {
    expect(timesProblem(['04:00', '', '10:00', ''])).toEqual({ message: 'Every row needs a time', rows: [1, 3] });
  });

  it('names a time listed twice, and marks the rows that repeat one above them', () => {
    expect(timesProblem(['04:00', '10:00', '04:00'])).toEqual({ message: '04:00 is listed twice', rows: [2] });
    expect(timesProblem(['10:00', '04:00', '04:00', '10:00'])).toEqual({ message: '04:00 is listed twice', rows: [2, 3] });
  });
});

describe('nextTime', () => {
  it('starts at noon', () => {
    expect(nextTime([])).toBe('12:00');
    expect(nextTime([''])).toBe('12:00');
  });

  it('takes the full hour six hours after the last time, across midnight', () => {
    expect(nextTime(['04:00'])).toBe('10:00');
    expect(nextTime(['01:00', '22:30'])).toBe('04:00');
    expect(nextTime(['20:00', ''])).toBe('02:00');
  });

  it('skips hours that are taken', () => {
    expect(nextTime(['04:00', '10:00', '16:00', '22:00'])).toBe('05:00');
  });

  it('gives nothing when every full hour is taken', () => {
    const all = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, '0')}:00`);
    expect(nextTime(all)).toBe('');
  });
});
