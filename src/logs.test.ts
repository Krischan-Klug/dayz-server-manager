import { describe, expect, it } from 'vitest';
import { LogBus } from './logs.js';

describe('LogBus', () => {
  it('prints manager and Steam lines for docker logs, but not the game output the runner prints already', () => {
    const printed: string[] = [];
    const log = new LogBus(1500, (line) => printed.push(line));
    log.push('manager', 'Starting server');
    log.push('steam', 'Success!');
    log.push('server', 'Mission read.', '2026-12-01T10:00:00.000Z');
    expect(printed).toEqual(['[manager] Starting server', '[steam] Success!']);
    expect(log.retained().map(({ source, text }) => `${source}: ${text}`)).toEqual(['manager: Starting server', 'steam: Success!', 'server: Mission read.']);
    expect(log.retained().at(-1)?.at).toBe('2026-12-01T10:00:00.000Z');
  });
});
