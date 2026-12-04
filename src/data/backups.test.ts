import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { beforeEach, describe, expect, it } from 'vitest';
import type { BackupManifest, Origin } from '../shared/types.js';
import { entriesOf, StoppedGame, testFolder } from '../testing.js';
import { ArchiveDir, receive } from './archives.js';
import { Backups } from './backups.js';

const { at, put, text, exists } = testFolder();
let origin: Origin;
let events: string[];
let logs: string[];
const world = (mission = 'empty.sahrani') => `server/mpmissions/${mission}/storage_1`;

const backups = (keep = 5, from = () => origin) =>
  new Backups({
    dir: at('backups'),
    serverDir: at('server'),
    origin: from,
    keep: () => keep,
    record: (type, line) => events.push(`${type}: ${line}`),
    log: (line) => logs.push(line),
  });
/** Takes a backup by hand, or as a planned restart does, of a game that ended cleanly or not; answers with it. */
async function take(reason: 'manual' | 'restart' = 'manual', clean = true, keep?: number) {
  const game = new StoppedGame(clean);
  await (reason === 'manual' ? backups(keep).backUp(game) : backups(keep).duringRestart(game).task(() => {}));
  return (await backups().list())[0]!;
}

/** A hand-made .tar.gz, for archives `tar` would not write. */
function tarGz(entries: { name: string; type?: string; content?: string; link?: string; mode?: string }[]): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const content = Buffer.from(entry.content ?? '');
    const header = Buffer.alloc(512);
    header.write(entry.name, 0, 100);
    header.write(`${entry.mode ?? (entry.type === '5' ? '0000755' : '0000644')}\0`, 100);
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
  JSON.stringify({ format: 1, createdAt: '2026-11-01T10:00:00.000Z', reason: 'manual', cleanStop: true, ...origin, parts: ['world'], ...changes });

const upload = (archive: Buffer) => backups().upload(Readable.from([archive]));
/** How many safety backups of a kind are on disk right now */
const safetyBackups = (reason: 'before-restore' | 'before-wipe') => fs.readdirSync(at('backups')).filter((name) => name.endsWith(`_${reason}.tar.gz`)).length;

beforeEach(() => {
  events = [];
  logs = [];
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
  it('takes a manual backup as one operation that changes nothing on the server, and records it', async () => {
    const game = new StoppedGame();
    await backups().backUp(game);
    expect(game.ran).toEqual([{ operation: 'Creating backup', changing: false }]);
    const [backup] = await backups().list();
    expect(backup!.manifest).toEqual({ format: 1, createdAt: expect.any(String), reason: 'manual', cleanStop: true, ...origin, parts: ['world', 'profiles', 'access'] });
    expect(events).toEqual([`backup: Backup created: ${backup!.name}`]);
  });

  it('marks every backup taken after an unclean end of the game, and an upload keeps the mark', async () => {
    await backups().backUp(new StoppedGame(false));
    await take('restart', false);
    const [restart, manual] = await backups().list();
    expect([manual!.manifest, restart!.manifest]).toMatchObject([
      { reason: 'manual', cleanStop: false },
      { reason: 'restart', cleanStop: false },
    ]);
    expect(events).toEqual([`backup: Backup created: ${manual!.name} (after an unclean stop)`, `backup: Backup created: ${restart!.name} (after an unclean stop)`]);

    await backups().restore(manual!.name, ['world'], new StoppedGame(false));
    await backups().wipe('players', new StoppedGame(false));
    const safeties = (await backups().list()).filter((backup) => backup.manifest!.reason.startsWith('before-'));
    expect(safeties.map((backup) => backup.manifest!.cleanStop)).toEqual([false, false]);

    const uploaded = await upload(fs.readFileSync(backups().fileOf(manual!.name)));
    expect(uploaded.manifest).toMatchObject({ reason: 'upload', cleanStop: false });
  });

  it('fails a manual backup without declaring a change: nothing to back up is only the answer, a failed backup also an event', async () => {
    fs.rmSync(at('server'), { recursive: true });
    const game = new StoppedGame();
    await expect(backups().backUp(game)).rejects.toThrow('Nothing to back up yet');
    expect(events).toEqual([]);

    const failing = backups(5, () => {
      throw new Error('no space');
    });
    await expect(failing.backUp(game)).rejects.toThrow('no space');
    expect(events).toEqual(['backup-failed: Backup failed: no space']);
    expect(game.ran.map((run) => run.changing)).toEqual([false, false]);
  });

  it('takes the backup of a planned restart as work that never fails: a backup that cannot be taken is recorded, and the restart goes on', async () => {
    const game = new StoppedGame();
    const { operation, task } = backups().duringRestart(game);
    expect(operation).toBe('Creating backup');
    let changing = false;
    await task(() => (changing = true));
    const [backup] = await backups().list();
    expect(backup!.manifest).toMatchObject({ reason: 'restart', cleanStop: true });
    expect(events).toEqual([`backup: Backup created: ${backup!.name}`]);

    const failing = backups(5, () => {
      throw new Error('no space');
    });
    await failing.duringRestart(game).task(() => (changing = true));
    expect(events.slice(1)).toEqual(['backup-failed: Backup before the restart failed: no space']);
    expect(logs).toEqual([]);

    // Nothing to back up yet is neither a backup nor a failure.
    fs.rmSync(at('server'), { recursive: true });
    await backups().duringRestart(game).task(() => (changing = true));
    expect(events).toHaveLength(2);
    expect(logs).toEqual(['Backup skipped: nothing to back up yet']);
    expect(changing).toBe(false);
    expect(await backups().list()).toHaveLength(1);
  });

  it.skipIf(process.platform === 'win32')('takes no links into a backup: symbolic links stay out, hard links go in as copies', async () => {
    fs.symlinkSync('/etc/passwd', at('server/profiles/Mod/planted'));
    fs.linkSync(at('server/profiles/Mod/config.json'), at('server/profiles/Mod/config-copy.json'));
    const backup = await take();
    const entries = await entriesOf(backups().fileOf(backup.name));
    expect(entries).toEqual(expect.arrayContaining(['profiles/Mod/config.json', 'profiles/Mod/config-copy.json']));
    expect(entries).not.toContain('profiles/Mod/planted');
    // It restores, which a backup with a link would not.
    await backups().restore(backup.name, ['profiles'], new StoppedGame());
    expect(text('server/profiles/Mod/config-copy.json')).toBe('mod v1');
  });

  it('writes the manifest first and the world, profiles/ without logs and the access lists', async () => {
    const backup = await take();
    expect(backup.manifest).toMatchObject({ format: 1, reason: 'manual', ...origin, parts: ['world', 'profiles', 'access'] });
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

  // What the check of a new archive refuses must not get into one: each such backup would fail.
  it('leaves out of profiles/ exactly what an archive refuses or never needs: native code under any ending, logs and dumps', async () => {
    for (const name of ['x.dll.1', 'libmod.so.1.2', 'Mod/tool.EXE', 'Mod/crash.mdmp', 'server.ADM']) put(`server/profiles/${name}`, 'x');
    put('server/profiles/Mod/also.json', 'kept');
    const backup = await take();
    const entries = (await entriesOf(backups().fileOf(backup.name))).filter((entry) => entry.startsWith('profiles/'));
    expect(entries.filter((entry) => !entry.endsWith('/')).sort()).toEqual(['profiles/Mod/also.json', 'profiles/Mod/config.json']);
  });

  it('counts every storage_* folder of the mission as world: backed up, wiped and replaced by a restore', async () => {
    put('server/mpmissions/empty.sahrani/storage_old/data/events.bin', 'old world');
    const backup = await take();
    expect(await entriesOf(backups().fileOf(backup.name))).toEqual(expect.arrayContaining(['world/storage_1/players.db', 'world/storage_old/data/events.bin']));
    await backups().wipe('all', new StoppedGame());
    expect(exists('server/mpmissions/empty.sahrani/storage_old')).toBe(false);
    expect(exists('server/mpmissions/empty.sahrani/init.c')).toBe(true);
    await backups().restore(backup.name, ['world'], new StoppedGame());
    expect(text('server/mpmissions/empty.sahrani/storage_old/data/events.bin')).toBe('old world');
  });

  it('lists archives without a valid manifest as invalid', async () => {
    await take();
    put('backups/2020-01-01_00-00-00.tar.gz', 'not an archive');
    fs.utimesSync(at('backups/2020-01-01_00-00-00.tar.gz'), 1_577_836_800, 1_577_836_800);
    const list = await backups().list();
    expect(list.map((backup) => backup.manifest?.reason ?? null)).toEqual(['manual', null]);
    await expect(backups().check('2020-01-01_00-00-00.tar.gz', ['world'])).rejects.toThrow('invalid');
  });

  it('lists only complete archives; an interrupted write leaves nothing behind after the next start', async () => {
    class Archives extends ArchiveDir<BackupManifest> {
      add = (write: (file: string) => Promise<unknown>) => this.addArchive('manual', write);
    }
    const archives = new Archives(at('backups'), { manifest: 'backup.json', parse: (value) => value as BackupManifest, allows: () => true, maxUnpackedBytes: 1e6 });
    let finish!: () => void;
    const writing = archives.add(async (file) => {
      fs.writeFileSync(file, 'half an archive');
      await new Promise<void>((resolve) => (finish = resolve));
    });
    expect(await archives.list()).toEqual([]);
    const [partial] = fs.readdirSync(at('backups'));
    expect(() => archives.fileOf(partial!)).toThrow('not found');
    // A new start, as after the manager died mid-write.
    backups();
    expect(fs.readdirSync(at('backups'))).toEqual([]);

    finish();
    await expect(writing).rejects.toThrow();
    await expect(archives.add(async (file) => {
      fs.writeFileSync(file, 'half an archive');
      throw new Error('tar failed');
    })).rejects.toThrow('tar failed');
    expect(fs.readdirSync(at('backups'))).toEqual([]);
  });

  it('keeps only the newest automatic backups; manual and uploaded ones stay', async () => {
    await take('manual', true, 1);
    await take('restart', true, 1);
    await take('restart', true, 1);
    await take('manual', true, 1);
    await upload(fs.readFileSync(backups().fileOf((await backups().list())[0]!.name)));
    expect((await backups(1).list()).map((backup) => backup.manifest!.reason).sort()).toEqual(['manual', 'manual', 'restart', 'upload']);
  });

  it('never counts unclean automatic backups toward the limit, and deletes all older than the oldest clean one kept', async () => {
    for (const clean of [true, false, true, false, true, false]) await take('restart', clean, 2);
    await take('manual', false, 2);
    const list = await backups(2).list();
    expect(list.map((backup) => `${backup.manifest!.reason} ${backup.manifest!.cleanStop}`)).toEqual([
      'manual false',
      'restart false',
      'restart true',
      'restart false',
      'restart true',
    ]);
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

  it('takes over an upload whose folders and files not even their owner may open', async () => {
    const backup = await upload(
      tarGz([
        { name: 'backup.json', content: manifest() },
        { name: 'world/storage_1/', type: '5', mode: '0000000' },
        { name: 'world/storage_1/players.db', content: 'locked players', mode: '0000000' },
      ]),
    );
    // Nothing of the unpacked copy is left behind.
    expect(fs.readdirSync(at('backups'))).toEqual([backup.name]);
    expect(await entriesOf(backups().fileOf(backup.name))).toContain('world/storage_1/players.db');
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

  it('refuses native code in an upload and leaves it out of a backup', async () => {
    const native = tarGz([{ name: 'backup.json', content: manifest({ parts: ['profiles'] }) }, { name: 'profiles/Mod/loader.so', content: 'x' }]);
    await expect(upload(native)).rejects.toThrow('profiles/Mod/loader.so: not expected here');
    put('server/profiles/Mod/helper.dll', 'native');
    const backup = await take();
    expect((await entriesOf(backups().fileOf(backup.name))).filter((entry) => entry.endsWith('.dll'))).toEqual([]);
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
    const backup = await take();
    put(`${world()}/players.db`, 'players v2');
    fs.rmSync(at(`${world()}/data`), { recursive: true });
    put('server/mpmissions/empty.sahrani/storage_2/players.db', 'another instance id');
    put('server/profiles/Mod/config.json', 'mod v2');
    put('server/profiles/Mod/created-later.json', 'gone with Mod/');
    put('server/profiles/Other/data.json', 'stays');
    put('server/ban.txt', 'bans v2');

    const game = new StoppedGame();
    await backups().restore(backup.name, ['world'], game);
    expect(text(`${world()}/players.db`)).toBe('players v1');
    expect(text(`${world()}/data/events.bin`)).toBe('world v1');
    expect(exists('server/mpmissions/empty.sahrani/storage_2')).toBe(false);
    expect(text('server/mpmissions/empty.sahrani/init.c')).toBe('mission file, not world');
    expect(text('server/profiles/Mod/config.json')).toBe('mod v2');
    expect(text('server/ban.txt')).toBe('bans v2');

    await backups().restore(backup.name, ['profiles', 'access'], game);
    expect(text('server/profiles/Mod/config.json')).toBe('mod v1');
    expect(exists('server/profiles/Mod/created-later.json')).toBe(false);
    expect(text('server/profiles/Other/data.json')).toBe('stays');
    expect(text('server/profiles/DayZServer_x64.RPT')).toBe('rpt');
    expect(text('server/ban.txt')).toBe('bans v1');
    expect(game.ran).toEqual([{ operation: 'Restoring backup', changing: true }, { operation: 'Restoring backup', changing: true }]);
    expect(events.at(-1)).toMatch(/^restored: Backup restored: .+ \(profiles, access\)\. The previous state is saved as .+before-restore/);
  });

  it('restores the world into another mission on the same map, but refuses another map', async () => {
    const backup = await take();
    origin = { ...origin, mission: 'custom.sahrani' };
    await backups().restore(backup.name, ['world'], new StoppedGame());
    expect(text(`${world('custom.sahrani')}/players.db`)).toBe('players v1');

    origin = { ...origin, mission: 'dayzOffline.chernarusplus' };
    await expect(backups().check(backup.name, ['world'])).rejects.toThrow('the map sahrani, the current mission dayzOffline.chernarusplus is on chernarusplus');
    await expect(backups().check(backup.name, ['profiles'])).resolves.toMatchObject({ mission: 'empty.sahrani' });
    await expect(backups().check(backup.name, ['world', 'nothing' as 'world'])).rejects.toThrow('does not contain');
  });

  it('saves the current state as a safety backup before it declares the first change of a restore', async () => {
    const backup = await take();
    put(`${world()}/players.db`, 'players v2');
    const whenChanging: string[] = [];
    const game = new StoppedGame(true, () => whenChanging.push(`${safetyBackups('before-restore')} safety backup, ${text(`${world()}/players.db`)}`));
    await backups().restore(backup.name, ['world'], game);

    expect(whenChanging).toEqual(['1 safety backup, players v2']);
    expect(text(`${world()}/players.db`)).toBe('players v1');
    const safety = (await backups().list()).find((candidate) => candidate.manifest?.reason === 'before-restore')!;
    expect(safety.manifest).toMatchObject({ parts: ['world', 'profiles', 'access'] });
    // The safety backup holds the state from before the restore.
    await backups().restore(safety.name, ['world'], new StoppedGame());
    expect(text(`${world()}/players.db`)).toBe('players v2');
  });

  it('wipes the world, the players or both, each after a safety backup', async () => {
    put(`${world()}/backup/000/types.bin`, 'kept by the game');
    put(`${world()}/spawnpoints.bin`, 'spawns');
    const whenChanging: string[] = [];
    const game = new StoppedGame(true, () => whenChanging.push(`${safetyBackups('before-wipe')} safety backup, ${text(`${world()}/players.db`)}`));
    await backups().wipe('players', game);
    expect(game.ran).toEqual([{ operation: 'Wiping', changing: true }]);
    expect(whenChanging).toEqual(['1 safety backup, players v1']);
    expect(exists(`${world()}/players.db`)).toBe(false);
    expect(text(`${world()}/data/events.bin`)).toBe('world v1');
    expect(events.at(-1)).toMatch(/^wiped: Wiped: players, world kept\. The previous state is saved as .+before-wipe/);

    put(`${world()}/players.db`, 'players v2');
    await backups().wipe('world', new StoppedGame());
    expect(fs.readdirSync(at(world()))).toEqual(['players.db']);
    expect(text('server/mpmissions/empty.sahrani/init.c')).toBe('mission file, not world');

    await backups().wipe('all', new StoppedGame());
    expect(exists(world())).toBe(false);
    expect(text('server/profiles/Mod/config.json')).toBe('mod v1');

    // The safety backups count as automatic ones and hold what was there.
    const safeties = (await backups().list()).filter((backup) => backup.manifest?.reason === 'before-wipe');
    expect(safeties).toHaveLength(3);
    await backups().restore(safeties[0]!.name, ['world'], new StoppedGame());
    expect(text(`${world()}/players.db`)).toBe('players v2');
  });

  it('deletes nothing when the safety backup of a wipe cannot be taken, and records the failure', async () => {
    const blocked = backups();
    // A file where the backups go: no archive can be written.
    put('backups', 'in the way');
    const game = new StoppedGame();
    await expect(blocked.wipe('all', game)).rejects.toThrow();
    expect(game.ran).toEqual([{ operation: 'Wiping', changing: false }]);
    expect(text(`${world()}/players.db`)).toBe('players v1');
    expect(text(`${world()}/data/events.bin`)).toBe('world v1');
    expect(events).toEqual([expect.stringMatching(/^operation-failed: Wipe failed: /)]);
  });

  it('declares no change when a restore fails before it changed anything, and records the failure', async () => {
    put(`${world()}/data/big.bin`, randomBytes(400_000));
    const backup = await take();
    const file = backups().fileOf(backup.name);
    // Damaged after the manifest: the check passes, unpacking fails.
    fs.truncateSync(file, Math.floor(fs.statSync(file).size * 0.6));

    const game = new StoppedGame();
    await expect(backups().restore(backup.name, ['world'], game)).rejects.toThrow(/^Restore failed: .+ The previous state is saved as .+before-restore/);
    expect(game.ran).toEqual([{ operation: 'Restoring backup', changing: false }]);
    expect(text(`${world()}/players.db`)).toBe('players v1');
    expect(events.filter((event) => event.startsWith('restored'))).toEqual([]);
    expect(events.at(-1)).toMatch(/^operation-failed: Restore failed: /);
  });

  it('puts everything back when a restore fails halfway, after it declared the change', async () => {
    const backup = await take();
    put(`${world()}/players.db`, 'players v2');
    put('server/ban.txt', 'bans v2');
    // battleye/ is now a file: the last access list cannot be put in place.
    fs.rmSync(at('server/battleye'), { recursive: true });
    put('server/battleye', 'in the way');

    const game = new StoppedGame();
    await expect(backups().restore(backup.name, ['world', 'access'], game)).rejects.toThrow('Restore failed');
    expect(game.ran).toEqual([{ operation: 'Restoring backup', changing: true }]);
    expect(text(`${world()}/players.db`)).toBe('players v2');
    expect(text(`${world()}/data/events.bin`)).toBe('world v1');
    expect(text('server/ban.txt')).toBe('bans v2');
    expect(events.at(-1)).toMatch(/^operation-failed: Restore failed: /);
  });
});
