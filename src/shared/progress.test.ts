import { describe, expect, it } from 'vitest';
import { fractionOf, measureOf } from './progress.js';

describe('progress', () => {
  it('gives a fraction only for what is known', () => {
    expect(fractionOf({ step: 'Signing in to Steam' })).toBeNull();
    expect(fractionOf({ step: 'Downloading the game', percent: 45 })).toBe(0.45);
    expect(fractionOf({ step: 'Downloading the game', percent: 120 })).toBe(1);
    // The fourth of fourteen mods has begun: three are done.
    expect(fractionOf({ step: 'Mod 4 of 14: CF', series: { index: 4, count: 14 } })).toBeCloseTo(3 / 14);
    expect(fractionOf({ step: 'Item 2 of 4', series: { index: 2, count: 4 }, percent: 50 })).toBe(0.375);
    expect(fractionOf({ step: 'Nothing to count', series: { index: 1, count: 0 } })).toBeNull();
  });

  it('writes percentage and sizes as text', () => {
    expect(measureOf({ step: 'Signing in to Steam' })).toBeNull();
    expect(measureOf({ step: 'Updating SteamCMD', percent: 99.7 })).toBe('99 %');
    expect(measureOf({ step: 'Downloading the game', percent: 44.98, bytes: { done: 50053600, total: 111284048 } })).toBe('44 % · 47.7 MB of 106.1 MB');
  });
});
