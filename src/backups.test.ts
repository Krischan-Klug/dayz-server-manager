import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { beforeEach, describe, expect, it } from 'vitest';
import { receive, scanTar } from './archives.js';
import { Backups } from './backups.js';
import type { Downtime } from './server/controller.js';
import type { BackupManifest, Origin } from './shared/types.js';

let root: string;
let origin: Origin;
let events: string[];
const at = (file: string) => path.join(root, file);
const put = (file: string, content: string | Buffer) => {
  fs.mkdirSync(path.dirname(at(file)), { recursive: true });
  fs.writeFileSync(at(file), content);
};
const text = (file: string) => fs.readFileSync(at(file), 'utf8');
const exists = (file: string) => fs.existsSync(at(file));
const world = (mission = 'empty.sahrani') => `server/mpmissions/${mission}/storage_1`;

const backups = (keep = 5) =>
  new Backups({ dir: at('backups'), serverDir: at('server'), origin: () => origin, keep: () => keep, record: (type, line) => events.push(`${type}: ${line}`) });

async function entriesOf(file: string): Promise<string[]> {
  const entries: string[] = [];
  await scanTar(file, (entry) => void entries.push(entry.path));
  return entries;
}

/** A hand-made .tar.gz, for archives `tar` would not write. */
function tarGz(entries: { name: string; type?: string; content?: string; link?: string }[]): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const content = Buffer.from(entry.content ?? '');
    const header = Buffer.alloc(512);
    header.write(entry.name, 0, 100);
    header.write('0000644\0', 100);
    header.write('0000000\0', 108);
    header.write('0000000\0', 116);
    header.write(`${content.length.toString(8).padStart(11, '0')}\0`, 124);
    header.write('00000000000\0', 136);
    header.write('        ', 148);
    header.write(entry.type ?? '0', 156);
    header.write(entry.link ?? '', 157);
    header.write('ustar\0', 257);
    header.write('00', 263);
    const sum = header.reduce((total, byte) => total + byte, 0);
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    blocks.push(header, content, Buffer.alloc((512 - (content.length % 512)) % 512));
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

const manifest = (changes: Partial<BackupManifest> = {}): string =>
  JSON.stringify({ format: 1, createdAt: '2026-11-01T10:00:00.000Z', reason: 'manual', live: false, ...origin, parts: ['world'], ...changes });

const upload = (archive: Buffer) => backups().upload(Readable.from([archive]));

/** Runs the task like the controller: stops a running game, starts it again only after success. */
class FakeServer implements Downtime {
  readonly steps: string[] = [];
  constructor(public running: boolean) {}

  async whileStopped(activity: string, task: () => Promise<void>): Promise<void> {
    const wasRunning = this.running;
    if (wasRunning) this.steps.push('stop');
    this.running = false;
    this.steps.push(activity);
    await task();
    if (wasRunning) {
      this.steps.push('start');
      this.running = true;
    }
  }
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'dzm-'));
  events = [];
  origin = { instance: 'Test', mission: 'empty.sahrani', gameBuild: '100', mods: [{ id: '1', name: 'cf', title: 'CF' }] };
  put(`${world()}/data/events.bin`, 'world v1');
  put(`${world()}/players.db`, 'players v1');
  put('server/mpmissions/empty.sahrani/init.c', 'mission file, not world');
  put('server/profiles/Mod/config.json', 'mod v1');
  put('server/profiles/Mod/logs/today.log', 'log');
  put('server/profiles/DayZServer_x64.RPT', 'rpt');
  put('server/ban.txt', 'bans v1');
  put('server/battleye/bans.txt', 'be bans v1');
});

describe('Backups', () => {
  it('writes the manifest first and the world, profiles/ without logs and the access lists', async () => {
    const backup = await backups().create('manual', true);
    expect(backup.manifest).toMatchObject({ format: 1, reason: 'manual', live: true, ...origin, parts: ['world', 'profiles', 'access'] });
    const entries = await entriesOf(backups().fileOf(backup.name));
    expect(entries[0]).toBe('backup.json');
    expect(entries).toEqual(
      expect.arrayContaining([
        'world/storage_1/data/events.bin',
        'world/storage_1/players.db',
        'profiles/Mod/config.json',
        'access/ban.txt',
        'access/battleye/bans.txt',
      ]),
    );
    expect(entries.filter((entry) => /\.(log|rpt)$/i.test(entry) || entry.includes('init.c'))).toEqual([]);
  });

  it('lists archives without a valid manifest as invalid', async () => {
    await backups().create('manual', false);
    put('backups/2020-01-01_00-00-00.tar.gz', 'not an archive');
    fs.utimesSync(at('backups/2020-01-01_00-00-00.tar.gz'), 1_577_836_800, 1_577_836_800);
    const list = await backups().list();
    expect(list.map((backup) => backup.manifest?.reason ?? null)).toEqual(['manual', null]);
    await expect(backups().check('2020-01-01_00-00-00.tar.gz', ['world'])).rejects.toThrow('invalid');
  });

  it('keeps only the newest automatic backups; manual and uploaded ones stay', async () => {
    await backups(1).create('manual', false);
    await backups(1).create('restart', false);
    await backups(1).create('restart', false);
    await backups(1).create('manual', false);
    await upload(fs.readFileSync(backups().fileOf((await backups().list())[0]!.name)));
    expect((await backups(1).list()).map((backup) => backup.manifest!.reason).sort()).toEqual(['manual', 'manual', 'restart', 'upload']);
  });

  it('takes an upload over as `upload` and keeps its other fields', async () => {
    const backup = await upload(
      tarGz([
        { name: 'backup.json', content: manifest({ instance: 'Elsewhere', parts: ['world', 'access'] }) },
        { name: 'world/storage_1/', type: '5' },
        { name: 'world/storage_1/players.db', content: 'uploaded players' },
        { name: 'access/ban.txt', content: 'uploaded bans' },
      ]),
    );
    expect(backup.manifest).toMatchObject({ reason: 'upload', instance: 'Elsewhere', createdAt: '2026-11-01T10:00:00.000Z', parts: ['world', 'access'] });
  });

  it.each([
    ['a path outside the archive', [{ name: 'world/storage_1/../../../escape.txt', content: 'x' }]],
    ['an absolute path', [{ name: '/etc/passwd', content: 'x' }]],
    ['a symbolic link', [{ name: 'world/storage_1/link', type: '2', link: '/etc/passwd' }]],
    ['a hard link', [{ name: 'world/storage_1/link', type: '1', link: 'backup.json' }]],
    ['a device', [{ name: 'world/storage_1/null', type: '3' }]],
    ['a global header', [{ name: 'pax_global_header', type: 'g', content: '30 path=../../escape.txt\n' }]],
    ['a long name outside the archive', [{ name: '././@LongLink', type: 'L', content: '../escape.txt' }, { name: 'world/storage_1/ok', content: 'x' }]],
    ['an unknown folder', [{ name: 'mpmissions/x/storage_1/players.db', content: 'x' }]],
    ['a file outside the access lists', [{ name: 'access/serverDZ.cfg', content: 'x' }]],
  ])('refuses an upload with %s', async (_, entries) => {
    await expect(upload(tarGz([{ name: 'backup.json', content: manifest() }, ...entries]))).rejects.toThrow('Not a valid backup');
    expect(exists('escape.txt')).toBe(false);
    expect(await backups().list()).toEqual([]);
  });

  it('refuses an upload without the manifest first, or with parts it does not contain', async () => {
    const data = { name: 'world/storage_1/players.db', content: 'x' };
    await expect(upload(tarGz([data]))).rejects.toThrow('backup.json is missing');
    await expect(upload(tarGz([data, { name: 'backup.json', content: manifest() }]))).rejects.toThrow('first entry');
    await expect(upload(tarGz([{ name: 'backup.json', content: manifest({ parts: ['world', 'profiles'] }) }, data]))).rejects.toThrow('do not match');
    await expect(upload(Buffer.from('not gzip'))).rejects.toThrow('Not a valid backup');
  });

  it('streams uploads to disk and stops at the size limit', async () => {
    await receive(Readable.from([Buffer.alloc(40), Buffer.alloc(10)]), at('ok.bin'), 50);
    expect(fs.statSync(at('ok.bin')).size).toBe(50);
    await expect(receive(Readable.from([Buffer.alloc(40), Buffer.alloc(40)]), at('big.bin'), 50)).rejects.toThrow('larger than');
    expect(exists('big.bin')).toBe(false);
  });

  it('restores each part: the world, profiles/ entry by entry and the access lists', async () => {
    const backup = await backups().create('manual', false);
    put(`${world()}/players.db`, 'players v2');
    fs.rmSync(at(`${world()}/data`), { recursive: true });
    put('server/mpmissions/empty.sahrani/storage_2/players.db', 'another instance id');
    put('server/profiles/Mod/config.json', 'mod v2');
    put('server/profiles/Mod/created-later.json', 'gone with Mod/');
    put('server/profiles/Other/data.json', 'stays');
    put('server/ban.txt', 'bans v2');

    const server = new FakeServer(false);
    await backups().restore(backup.name, ['world'], server);
    expect(text(`${world()}/players.db`)).toBe('players v1');
    expect(text(`${world()}/data/events.bin`)).toBe('world v1');
    expect(exists('server/mpmissions/empty.sahrani/storage_2')).toBe(false);
    expect(text('server/mpmissions/empty.sahrani/init.c')).toBe('mission file, not world');
    expect(text('server/profiles/Mod/config.json')).toBe('mod v2');
    expect(text('server/ban.txt')).toBe('bans v2');

    await backups().restore(backup.name, ['profiles', 'access'], server);
    expect(text('server/profiles/Mod/config.json')).toBe('mod v1');
    expect(exists('server/profiles/Mod/created-later.json')).toBe(false);
    expect(text('server/profiles/Other/data.json')).toBe('stays');
    expect(text('server/profiles/DayZServer_x64.RPT')).toBe('rpt');
    expect(text('server/ban.txt')).toBe('bans v1');
    expect(server.steps).toEqual(['Restoring backup', 'Restoring backup']);
    expect(events.at(-1)).toMatch(/^restored: Backup restored: .+ \(profiles, access\)\. The previous state is saved as .+before-restore/);
  });

  it('restores the world into another mission on the same map, but refuses another map', async () => {
    const backup = await backups().create('manual', false);
    origin = { ...origin, mission: 'custom.sahrani' };
    await backups().restore(backup.name, ['world'], new FakeServer(false));
    expect(text(`${world('custom.sahrani')}/players.db`)).toBe('players v1');

    origin = { ...origin, mission: 'dayzOffline.chernarusplus' };
    await expect(backups().check(backup.name, ['world'])).rejects.toThrow('the map sahrani, the current mission dayzOffline.chernarusplus is on chernarusplus');
    await expect(backups().check(backup.name, ['profiles'])).resolves.toMatchObject({ mission: 'empty.sahrani' });
    await expect(backups().check(backup.name, ['world', 'nothing' as 'world'])).rejects.toThrow('does not contain');
  });

  it('stops a running game, saves the current state, restores and starts again', async () => {
    const backup = await backups().create('manual', false);
    put(`${world()}/players.db`, 'players v2');
    const server = new FakeServer(true);
    await backups().restore(backup.name, ['world'], server);

    expect(server.steps).toEqual(['stop', 'Restoring backup', 'start']);
    expect(text(`${world()}/players.db`)).toBe('players v1');
    const safety = (await backups().list()).find((candidate) => candidate.manifest?.reason === 'before-restore')!;
    expect(safety.manifest).toMatchObject({ live: false, parts: ['world', 'profiles', 'access'] });
    // The safety backup holds the state from before the restore.
    origin = { ...origin };
    await backups().restore(safety.name, ['world'], new FakeServer(false));
    expect(text(`${world()}/players.db`)).toBe('players v2');
  });

  it('wipes the world, the players or both after a safety backup, and starts a running game again', async () => {
    put(`${world()}/backup/000/types.bin`, 'kept by the game');
    put(`${world()}/spawnpoints.bin`, 'spawns');
    const server = new FakeServer(true);
    await backups().wipe('players', server);
    expect(server.steps).toEqual(['stop', 'Wiping', 'start']);
    expect(exists(`${world()}/players.db`)).toBe(false);
    expect(text(`${world()}/data/events.bin`)).toBe('world v1');
    expect(events.at(-1)).toMatch(/^wiped: Wiped: players, world kept\. The previous state is saved as .+before-wipe/);

    put(`${world()}/players.db`, 'players v2');
    await backups().wipe('world', new FakeServer(false));
    expect(fs.readdirSync(at(world()))).toEqual(['players.db']);
    expect(text('server/mpmissions/empty.sahrani/init.c')).toBe('mission file, not world');

    await backups().wipe('all', new FakeServer(false));
    expect(exists(world())).toBe(false);
    expect(text('server/profiles/Mod/config.json')).toBe('mod v1');

    // The safety backups count as automatic ones and hold what was there.
    const safeties = (await backups().list()).filter((backup) => backup.manifest?.reason === 'before-wipe');
    expect(safeties).toHaveLength(3);
    await backups().restore(safeties[0]!.name, ['world'], new FakeServer(false));
    expect(text(`${world()}/players.db`)).toBe('players v2');
  });

  it('leaves the game stopped and names the safety backup when the restore fails', async () => {
    put(`${world()}/data/big.bin`, randomBytes(400_000));
    const backup = await backups().create('manual', false);
    const file = backups().fileOf(backup.name);
    // Damaged after the manifest: the check passes, unpacking fails.
    fs.truncateSync(file, Math.floor(fs.statSync(file).size * 0.6));

    const server = new FakeServer(true);
    await expect(backups().restore(backup.name, ['world'], server)).rejects.toThrow(/^Restore failed: .+ The previous state is saved as .+before-restore/);
    expect(server.steps).toEqual(['stop', 'Restoring backup']);
    expect(server.running).toBe(false);
    expect(text(`${world()}/players.db`)).toBe('players v1');
    expect(events.filter((event) => event.startsWith('restored'))).toEqual([]);
  });
});
