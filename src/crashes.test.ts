import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CrashReports } from './crashes.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dzm-'));
const origin = () => ({ instance: 'Test', mission: 'empty.sahrani', gameBuild: null, mods: [] });

describe('CrashReports', () => {
  it('keeps the newest ten', () => {
    const root = tmp();
    const crashes = new CrashReports({ dir: path.join(root, 'crashes'), profilesDir: path.join(root, 'profiles'), origin, log: () => {} });
    for (let minute = 0; minute < 12; minute++) {
      crashes.record('2026-12-01T09:00:00.000Z', { code: 1, signal: null, at: new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString() });
    }
    const list = crashes.list();
    expect(list).toHaveLength(10);
    expect(list[0]).toMatchObject({ at: '2026-12-01T10:11:00.000Z', uptime: '1 h 11 min', exit: 'code 1' });
    expect(list.at(-1)?.at).toBe('2026-12-01T10:02:00.000Z');
    expect(crashes.read(list[0]!.name)).toContain('None written during this run.');
  });

  it('never throws, so a failing report cannot stop the crash restart', () => {
    const root = tmp();
    const blocker = path.join(root, 'file');
    fs.writeFileSync(blocker, '');
    const logs: string[] = [];
    const crashes = new CrashReports({ dir: path.join(blocker, 'crashes'), profilesDir: path.join(root, 'profiles'), origin, log: (text) => logs.push(text) });
    expect(() => crashes.record('2026-12-01T09:00:00.000Z', { code: 1, signal: null, at: '2026-12-01T10:00:00.000Z' })).not.toThrow();
    expect(logs).toEqual([expect.stringMatching(/^Crash report not written: /)]);
  });
});
