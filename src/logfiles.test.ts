import fs from 'node:fs';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { describe, expect, it } from 'vitest';
import { LogFiles, logKind, pruneLogs } from './logfiles.js';
import { tempDir } from './testing.js';

/** A server folder; `put` writes a file `age` seconds old. */
function serverDir() {
  const root = tempDir();
  const put = (file: string, age = 0, content: string | Buffer = '') => {
    const full = path.join(root, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
    const time = Date.now() / 1000 - age;
    fs.utimesSync(full, time, time);
  };
  return { root, put };
}

it('tells the kinds of log apart', () => {
  expect(logKind('profiles/DayZServer_x64_2026-11-30_10-00-00.RPT')).toBe('rpt');
  expect(logKind('profiles/DayZServer_x64_2026-11-30_10-00-00.ADM')).toBe('adm');
  expect(logKind('profiles/script_2026-11-30_10-00-00.log')).toBe('script');
  expect(logKind('profiles/crash_2026-11-30_10-00-00.log')).toBe('crash');
  expect(logKind('error_2026-11-30_10-00-00.log')).toBe('error');
  expect(logKind('profiles/server.log')).toBe('other');
  expect(logKind('profiles/crash_2026.mdmp')).toBe('other');
  expect(logKind('profiles/Mod/Logs/x_1.log')).toBe('other');
  expect(logKind('profiles/error_1.log')).toBe('other');
  expect(logKind('profiles/Mod/config.json')).toBeNull();
  expect(logKind('server.log')).toBeNull();
  expect(logKind('mpmissions/m/storage_1/x.log')).toBeNull();
});

it('keeps the newest logs and dumps of each kind and leaves everything else alone', () => {
  const { root, put } = serverDir();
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

describe('LogFiles', () => {
  it('lists the game logs newest first and marks those of the running server', () => {
    const { root, put } = serverDir();
    put('profiles/DayZServer_old.RPT', 600, 'old');
    put('profiles/DayZServer_new.RPT', 10, 'new run');
    put('profiles/DayZServer_new.ADM', 20);
    put('profiles/crash_new.log', 5);
    put('error_new.log', 30);
    put('profiles/server.log', 1);
    put('profiles/Mod/Logs/mod_1.log', 1);
    put('profiles/crash_new.mdmp', 1);

    let startedAt: string | null = new Date(Date.now() - 60_000).toISOString();
    const logs = new LogFiles(root, () => startedAt);
    expect(logs.list()).toEqual([
      { name: 'crash_new.log', kind: 'crash', size: 0, modified: expect.any(String), current: true },
      { name: 'DayZServer_new.RPT', kind: 'rpt', size: 7, modified: expect.any(String), current: true },
      { name: 'DayZServer_new.ADM', kind: 'adm', size: 0, modified: expect.any(String), current: true },
      { name: 'error_new.log', kind: 'error', size: 0, modified: expect.any(String), current: true },
      { name: 'DayZServer_old.RPT', kind: 'rpt', size: 3, modified: expect.any(String), current: false },
    ]);
    startedAt = null;
    expect(logs.list().some((file) => file.current)).toBe(false);
  });

  it('reads whole lines from the end and earlier parts going up', async () => {
    const { root, put } = serverDir();
    const lines = Array.from({ length: 100 }, (_, index) => `line ${index} ${'x'.repeat(index % 7)}`);
    put('profiles/s.RPT', 0, `${lines.join('\r\n')}\r\n`);
    const logs = new LogFiles(root, () => null);

    const last = await logs.read('s.RPT', undefined, 200);
    expect(last.end).toBe(last.size);
    expect(last.lines).toEqual(lines.slice(-last.lines.length));
    expect(last.lines.length).toBeGreaterThan(5);

    // Going up chunk by chunk gives the whole file, each part starting at a line.
    const read: string[] = [...last.lines];
    for (let chunk = last; chunk.start > 0; ) {
      chunk = await logs.read('s.RPT', chunk.start, 200);
      read.unshift(...chunk.lines);
    }
    expect(read).toEqual(lines);
  });

  it('reads a range that starts right at a line, a line longer than the limit and bytes that are not UTF-8', async () => {
    const { root, put } = serverDir();
    put('profiles/s.RPT', 0, 'aaaa\nbbbb\n');
    put('profiles/long.RPT', 0, `${'y'.repeat(50)}\n`);
    put('profiles/latin.RPT', 0, Buffer.from([0x61, 0xe4, 0x0a, 0xff, 0xfe, 0x62, 0x0a]));
    const logs = new LogFiles(root, () => null);

    expect(await logs.read('s.RPT', undefined, 5)).toEqual({ lines: ['bbbb'], start: 5, end: 10, size: 10 });
    expect(await logs.read('s.RPT', 5, 100)).toEqual({ lines: ['aaaa'], start: 0, end: 5, size: 10 });
    expect((await logs.read('long.RPT', undefined, 10)).lines).toEqual(['y'.repeat(10)]);
    expect((await logs.read('latin.RPT', undefined, 100)).lines).toEqual(['a�', '��b']);
  });

  it('searches one file ignoring case, at most 500 hits', async () => {
    const { root, put } = serverDir();
    put('profiles/s.RPT', 0, 'Mission read\r\nerror: one\nfine\nERROR: two\n');
    put('profiles/many.RPT', 0, 'hit\n'.repeat(600));
    const logs = new LogFiles(root, () => null);

    expect(await logs.search('s.RPT', 'Error')).toEqual({ hits: [{ line: 2, text: 'error: one' }, { line: 4, text: 'ERROR: two' }], truncated: false });
    const many = await logs.search('many.RPT', 'HIT');
    expect(many.hits).toHaveLength(500);
    expect(many.hits.at(-1)).toEqual({ line: 500, text: 'hit' });
    expect(many.truncated).toBe(true);
    expect(await text(await logs.stream('s.RPT'))).toContain('ERROR: two');
  });

  it('accepts only names in the listing', async () => {
    const { root, put } = serverDir();
    put('profiles/s.RPT');
    put('profiles/Mod/Logs/mod_1.log');
    put('secret.txt');
    const logs = new LogFiles(root, () => null);
    for (const name of ['../secret.txt', 'secret.txt', 'Mod/Logs/mod_1.log', 'mod_1.log', 'profiles/s.RPT', '']) {
      await expect(logs.read(name, undefined, 100)).rejects.toMatchObject({ status: 404 });
    }
  });

  // Not on Windows (CI runs it on Linux): symbolic links there need administrator rights.
  it.skipIf(process.platform === 'win32')('never lists or follows a link', async () => {
    const { root, put } = serverDir();
    put('secret.txt', 0, 'secret');
    fs.mkdirSync(path.join(root, 'profiles'));
    fs.symlinkSync(path.join(root, 'secret.txt'), path.join(root, 'profiles/linked.RPT'));
    const logs = new LogFiles(root, () => null);
    expect(logs.list()).toEqual([]);
    await expect(logs.read('linked.RPT', undefined, 100)).rejects.toMatchObject({ status: 404 });
  });
});
