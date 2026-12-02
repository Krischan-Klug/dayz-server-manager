import { describe, expect, it } from 'vitest';
import { nextTime, timesProblem } from './restarts';

describe('timesProblem', () => {
  it('accepts no times and distinct times', () => {
    expect(timesProblem([])).toBeUndefined();
    expect(timesProblem(['04:00', '16:00'])).toBeUndefined();
  });

  it('wants a time in every row', () => {
    expect(timesProblem(['04:00', ''])).toBe('Every row needs a time');
  });

  it('names a time listed twice', () => {
    expect(timesProblem(['04:00', '10:00', '04:00'])).toBe('04:00 is listed twice');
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
