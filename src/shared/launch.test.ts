import { describe, expect, it } from 'vitest';
import { argValue, hasFlag, withArgValue, withFlag } from './launch.js';

const ARGS = ['-adminlog', '-mystery=1', '-doLogs', '-freezecheck'];

describe('launch arguments', () => {
  it('finds flags in any case', () => {
    expect(hasFlag(ARGS, '-dologs')).toBe(true);
    expect(hasFlag(ARGS, '-AdminLog')).toBe(true);
    expect(hasFlag(ARGS, '-limitFPS')).toBe(false);
    expect(hasFlag(ARGS, '-mystery')).toBe(true);
  });

  it('switches a flag without touching the other arguments or their order', () => {
    expect(withFlag(ARGS, '-dologs', false)).toEqual(['-adminlog', '-mystery=1', '-freezecheck']);
    expect(withFlag(ARGS, '-dologs', true)).toEqual(ARGS);
    expect(withFlag(['-mystery=1'], '-adminlog', true)).toEqual(['-mystery=1', '-adminlog']);
    expect(withFlag([], '-adminlog', false)).toEqual([]);
  });

  it('never leaves a flag twice', () => {
    const twice = ['-adminlog', '-x', '-ADMINLOG'];
    expect(withFlag(twice, '-adminlog', true)).toEqual(['-adminlog', '-x']);
    expect(withFlag(twice, '-adminlog', false)).toEqual(['-x']);
  });

  it('reads and sets name=value arguments in place', () => {
    const args = ['-adminlog', '-limitfps=60', '-x'];
    expect(argValue(args, '-limitFPS')).toBe('60');
    expect(argValue(args, '-adminlog')).toBeUndefined();
    expect(argValue(args, '-y')).toBeUndefined();
    expect(withArgValue(args, '-limitFPS', 30)).toEqual(['-adminlog', '-limitFPS=30', '-x']);
    expect(withArgValue(args, '-limitFPS', undefined)).toEqual(['-adminlog', '-x']);
    expect(withArgValue(['-x'], '-limitFPS', 60)).toEqual(['-x', '-limitFPS=60']);
    expect(withArgValue(['-limitFPS=1', '-x', '-LIMITFPS=2'], '-limitFPS', 5)).toEqual(['-limitFPS=5', '-x']);
  });
});
