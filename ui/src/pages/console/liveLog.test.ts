import { describe, expect, it } from 'vitest';
import type { LogSource } from '../../../../src/shared/types';
import { trimPerSource, type LogLine } from './liveLog';

let id = 0;
const line = (source: LogSource): LogLine => ({ id: ++id, time: '', clock: '', source, text: `${source} ${id}` });

describe('trimPerSource', () => {
  it('keeps the newest entries of each source, in their order', () => {
    const [m1, s1, m2, g1, m3, s2] = [line('manager'), line('server'), line('manager'), line('steam'), line('manager'), line('server')];
    expect(trimPerSource([m1!, s1!, m2!, g1!, m3!, s2!], 2)).toEqual([s1, m2, g1, m3, s2]);
    expect(trimPerSource([m1!, s1!, m2!, g1!, m3!, s2!], 1)).toEqual([g1, m3, s2]);
  });

  it('keeps everything below the limit', () => {
    const lines = [line('manager'), line('server')];
    expect(trimPerSource(lines, 5)).toEqual(lines);
  });
});
