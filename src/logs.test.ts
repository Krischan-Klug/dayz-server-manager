import { afterEach, describe, expect, it, vi } from 'vitest';
import { LogBus } from './logs.js';

describe('LogBus', () => {
  afterEach(() => vi.restoreAllMocks());

  it('prints manager and Steam lines for docker logs, but not the game output the runner prints already', () => {
    const printed = vi.spyOn(console, 'log').mockImplementation(() => {});
    const log = new LogBus();
    log.push('manager', 'Starting server');
    log.push('steam', 'Success!');
    log.push('server', 'Mission read.', '2026-12-01T10:00:00.000Z');
    expect(printed.mock.calls).toEqual([['[manager] Starting server'], ['[steam] Success!']]);
    expect(log.history().map(({ source, text }) => `${source}: ${text}`)).toEqual(['manager: Starting server', 'steam: Success!', 'server: Mission read.']);
    expect(log.history().at(-1)?.time).toBe('2026-12-01T10:00:00.000Z');
  });
});
