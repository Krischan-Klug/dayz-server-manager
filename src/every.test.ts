import { afterEach, describe, expect, it, vi } from 'vitest';
import { every } from './every.js';

describe('every', () => {
  afterEach(() => vi.useRealTimers());

  it('runs the task each time, leaves out a turn while a run still goes, and stops', async () => {
    vi.useFakeTimers();
    let runs = 0;
    let finish = () => {};
    const stop = every(1000, () => {
      runs++;
      return new Promise<void>((resolve) => (finish = resolve));
    });
    await vi.advanceTimersByTimeAsync(3000);
    expect(runs).toBe(1);
    finish();
    await vi.advanceTimersByTimeAsync(1000);
    expect(runs).toBe(2);
    finish();
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(runs).toBe(2);
  });

  it('hands a failed run to the error handler and goes on', async () => {
    vi.useFakeTimers();
    const errors: unknown[] = [];
    let runs = 0;
    const stop = every(1000, async () => {
      if (++runs === 1) throw new Error('first');
    }, (error) => errors.push(error));
    await vi.advanceTimersByTimeAsync(2000);
    stop();
    expect(runs).toBe(2);
    expect(errors).toEqual([new Error('first')]);
  });
});
