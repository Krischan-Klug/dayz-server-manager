import { describe, expect, it } from 'vitest';
import { fileStamp, formatBytes, formatDuration, names, plural } from './format.js';

describe('format', () => {
  it('counts with the plural from two on', () => {
    expect([plural(0, 'mod'), plural(1, 'mod'), plural(2, 'mod')]).toEqual(['0 mods', '1 mod', '2 mods']);
  });

  it('lists the first five names and counts the rest', () => {
    expect(names([])).toBe('');
    expect(names(['a', 'b'])).toBe('a, b');
    expect(names(['a', 'b', 'c', 'd', 'e', 'f', 'g'])).toBe('a, b, c, d, e and 2 more');
  });

  it('formats sizes in binary units', () => {
    expect([512, 1536, 3.2 * 1024 ** 2, 5.84 * 1024 ** 3].map(formatBytes)).toEqual(['512 B', '1.5 KB', '3.2 MB', '5.8 GB']);
  });

  it('formats spans to the minute from a minute on', () => {
    expect([-5, 40_500, 5 * 60_000 + 59_000, 2 * 3_600_000 + 5 * 60_000].map(formatDuration)).toEqual(['0 s', '40 s', '5 min', '2 h 5 min']);
  });

  it('stamps file names in local time, sortable', () => {
    expect(fileStamp(new Date(2026, 11, 2, 15, 3, 8))).toBe('2026-12-02_15-03-08');
  });
});
