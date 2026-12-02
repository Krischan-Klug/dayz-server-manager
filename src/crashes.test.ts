import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CrashReports } from './crashes.js';
import { tempDir } from './testing.js';

const origin = () => ({ instance: 'Test', mission: 'empty.sahrani', gameBuild: null, mods: [] });

describe('CrashReports', () => {
  it('returns the name of each report and keeps the newest ten', () => {
    const root = tempDir();
    const crashes = new CrashReports({ dir: path.join(root, 'crashes'), profilesDir: path.join(root, 'profiles'), origin, log: () => {} });
    const names: (string | undefined)[] = [];
    for (let minute = 0; minute < 12; minute++) {
      names.push(crashes.record('2026-12-01T09:00:00.000Z', { code: 1, signal: null, at: new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString(), startedAt: '2026-12-01T09:00:00.000Z' }));
    }
    expect(names.map((name) => name !== undefined && crashes.has(name))).toEqual([false, false, ...Array<boolean>(10).fill(true)]);
    const newest = crashes.read(names.at(-1)!);
    for (const part of ['- Time: 2026-12-01T10:11:00.000Z', '- Uptime: 1 h 11 min', '- Exit: code 1', 'None written during this run.']) {
      expect(newest).toContain(part);
    }
    expect(crashes.has('../secrets.json')).toBe(false);
  });

  it('never throws, so a failing report cannot stop the crash restart', () => {
    const root = tempDir();
    const blocker = path.join(root, 'file');
    fs.writeFileSync(blocker, '');
    const logs: string[] = [];
    const crashes = new CrashReports({ dir: path.join(blocker, 'crashes'), profilesDir: path.join(root, 'profiles'), origin, log: (text) => logs.push(text) });
    expect(crashes.record('2026-12-01T09:00:00.000Z', { code: 1, signal: null, at: '2026-12-01T10:00:00.000Z', startedAt: '2026-12-01T09:00:00.000Z' })).toBeUndefined();
    expect(logs).toEqual([expect.stringMatching(/^Crash report not written: /)]);
  });
});
