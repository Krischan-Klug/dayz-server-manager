import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { pruneLogs } from './housekeeping.js';

it('keeps the newest logs and dumps of each kind and leaves everything else alone', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dzm-'));
  const put = (file: string, age: number) => {
    const full = path.join(root, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, '');
    const time = 1_000_000 - age;
    fs.utimesSync(full, time, time);
  };
  // Age in seconds; the stamps in the names do not decide, the modification time does.
  for (const [age, stamp] of [[3, '2026-11-28_10-00-00'], [2, '2026-11-29_10-00-00'], [1, '2026-11-30_10-00-00']] as const) {
    put(`profiles/DayZServer_x64_${stamp}.RPT`, age);
    put(`profiles/DayZServer_x64_${stamp}.ADM`, age);
    put(`profiles/script_${stamp}.log`, age);
    put(`profiles/crash_${stamp}.mdmp`, age);
    put(`profiles/ExpansionMod/Logs/ExpLog_${stamp}.log`, age);
    put(`error_${stamp}.log`, age);
  }
  put('profiles/server.log', 9);
  put('profiles/Mod/config.json', 9);
  put('mpmissions/m/storage_1/backup/x.log', 9);
  put('notes_2026.txt', 9);

  expect(pruneLogs(root, 2)).toBe(6);
  const left = fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .sort();
  expect(left.filter((file) => file.includes('2026-11-28'))).toEqual([]);
  expect(left).toEqual(
    expect.arrayContaining(['profiles/server.log', 'profiles/Mod/config.json', 'mpmissions/m/storage_1/backup/x.log', 'notes_2026.txt', 'error_2026-11-29_10-00-00.log']),
  );
  expect(left).toHaveLength(16);
});
