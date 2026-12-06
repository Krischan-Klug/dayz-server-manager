import fs from 'node:fs';
import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it } from 'vitest';
import { ConfigFiles } from '../config/files.js';
import { ConfigStore } from '../config/store.js';
import type { Downtime } from '../server/downtime.js';
import { DEFAULT_CONTENT } from '../shared/defaults.js';
import { entriesOf, StoppedGame, testFolder } from '../testing.js';
import { Packages } from './packages.js';
import { tar } from './tar.js';

const { at, put, text } = testFolder();

describe('Packages', () => {
  const store = () => new ConfigStore(at('instance.yaml'), at('content/content.yaml'), () => {});
  const files = (using = store()) => new ConfigFiles(at('install'), () => using.load().content.mission);
  let events: string[];
  const packages = (using = store()) =>
    new Packages({
      store: using,
      serverDir: at('install'),
      files: files(using),
      dir: at('packages'),
      stagingDir: at('staging'),
      origin: () => ({ instance: 'Dev', mission: using.load().content.mission, gameBuild: '100', mods: [{ id: '1', name: 'cf', title: 'CF' }] }),
      managerVersion: '1.2.3',
      record: (type, line) => events.push(`${type}: ${line}`),
    });
  const mission = 'install/mpmissions/m';
  const stageLatest = async () => packages().stage(packages().fileOf((await packages().list())[0]!.name));
  /** An import of every change the staged package offers. */
  const everything = (keepWorld = false) => ({ files: packages().preview()!.files.map((change) => change.path), keepWorld });

  beforeEach(() => {
    events = [];
  });

  it('writes a manifest as the first entry and lists packages with it', async () => {
    put('content/content.yaml', 'mission: m');
    const created = await packages().create('export');
    expect(created.manifest).toMatchObject({ format: 1, label: 'export', automatic: false, instance: 'Dev', managerVersion: '1.2.3', mission: 'm', gameBuild: '100' });
    const entries = await entriesOf(packages().fileOf(created.name));
    expect(entries[0]).toBe('manifest.json');
    expect((await packages().list()).map((item) => item.manifest?.label)).toEqual(['export']);
  });

  it('shows in detail what importing would change, and takes only the chosen files', async () => {
    // A hand-written, partial content.yaml is valid: missing keys come from the defaults.
    put('content/content.yaml', 'mission: m\nmods: [{ id: "1", name: a }, { id: "2", name: b }]\nsettings: { disableVoN: 0, motd: [hi] }');
    put(`${mission}/a.xml`, 'same');
    put(`${mission}/b.xml`, 'old');
    put(`${mission}/c.xml`, 'only in package');
    put('install/profiles/Mod/roles.json', 'v1');
    put('install/profiles/Mod/kept.json', 'kept');
    put('install/profiles/Other/new.json', 'new');
    put('install/profiles/server.log', 'not exported');
    await packages().create('export');

    // The "other instance": different settings and files.
    store().saveContent({
      ...DEFAULT_CONTENT,
      mission: 'm',
      mods: [{ id: '2', name: 'b' }, { id: '1', name: 'a' }, { id: '3', name: 'c', title: 'C' }],
      settings: { disableVoN: 1, instanceId: 1 },
    });
    put(`${mission}/b.xml`, 'new');
    fs.rmSync(at(`${mission}/c.xml`));
    put(`${mission}/d.xml`, 'only here');
    put(`${mission}/storage_1/data/world.bin`, 'world');
    put(`${mission}/script.log`, 'log');
    put('install/profiles/Mod/roles.json', 'v2');
    fs.rmSync(at('install/profiles/Mod/kept.json'));
    fs.rmSync(at('install/profiles/Other'), { recursive: true });
    put('install/profiles/Mod/created-here.json', 'stays');

    const preview = await stageLatest();
    expect(preview).toEqual({
      manifest: expect.objectContaining({ label: 'export', instance: 'Dev' }),
      installedBuild: '100',
      mission: null,
      mods: { added: [], removed: [{ id: '3', name: 'c', title: 'C' }], reordered: true },
      serverMods: { added: [], removed: [], reordered: false },
      settings: [
        { key: 'disableVoN', from: 1, to: 0 },
        { key: 'instanceId', from: 1, to: null },
        { key: 'motd', from: null, to: ['hi'] },
      ],
      files: [
        { path: 'mpmissions/m/b.xml', kind: 'changed' },
        { path: 'mpmissions/m/c.xml', kind: 'added' },
        { path: 'mpmissions/m/d.xml', kind: 'removed' },
        { path: 'profiles/Mod/kept.json', kind: 'added' },
        { path: 'profiles/Mod/roles.json', kind: 'changed' },
        { path: 'profiles/Other/new.json', kind: 'added' },
      ],
      gameFiles: [],
    });
    expect(packages().compare('mpmissions/m/b.xml')).toEqual({ current: 'new', package: 'old' });
    expect(packages().compare('profiles/Mod/roles.json')).toEqual({ current: 'v2', package: 'v1' });
    expect(() => packages().compare('../instance.yaml')).toThrow('not a config file');
    const game = new StoppedGame();
    // Refused by the check, before anything begins; an import nobody checked refuses the same way.
    // A file that is no change of the package: runtime data, or one that is the same on both sides.
    for (const file of ['profiles/server.log', 'mpmissions/m/a.xml']) {
      expect(() => packages().check({ files: [file], keepWorld: false })).toThrow(`${file}: not a change of this package`);
      await expect(packages().import({ files: [file], keepWorld: false }, game)).rejects.toThrow('not a change of this package');
    }
    expect(game.ran).toEqual([]);
    const chosen = ['mpmissions/m/b.xml', 'mpmissions/m/d.xml', 'profiles/Mod/kept.json'];
    expect(packages().check({ files: chosen, keepWorld: false })).toEqual(preview);

    await packages().import({ files: chosen, keepWorld: false }, game);
    expect(game.ran).toEqual([{ operation: 'Importing config package', changing: true }]);
    expect(text(`${mission}/b.xml`)).toBe('old');
    expect(fs.existsSync(at(`${mission}/d.xml`))).toBe(false);
    // What was not chosen stays as it is on the server: not added, not changed.
    expect(fs.existsSync(at(`${mission}/c.xml`))).toBe(false);
    // Runtime data is never touched.
    expect(text(`${mission}/storage_1/data/world.bin`)).toBe('world');
    expect(text(`${mission}/script.log`)).toBe('log');
    expect(text('install/profiles/Mod/roles.json')).toBe('v2');
    expect(text('install/profiles/Mod/kept.json')).toBe('kept');
    expect(fs.existsSync(at('install/profiles/Other'))).toBe(false);
    expect(text('install/profiles/Mod/created-here.json')).toBe('stays');
    expect(store().load().content.mods.map((mod) => mod.id)).toEqual(['1', '2']);
    expect(packages().preview()).toBeNull();
    expect(events).toEqual(['imported: Config package "export" from Dev imported']);
  });

  it('exports the live mission folder without runtime data', async () => {
    put('content/content.yaml', 'mission: m');
    put(`${mission}/expansion/settings/General.json`, '{"written":"by a mod"}');
    put(`${mission}/storage_1/players.db`, 'world');
    put('install/mpmissions/other/init.c', 'another mission');
    const created = await packages().create('export');
    const entries = await entriesOf(packages().fileOf(created.name));
    expect(entries.filter((entry) => entry.includes('.'))).toEqual(['manifest.json', 'content.yaml', 'files/mpmissions/m/expansion/settings/General.json']);
  });

  it('saves the current configuration to the history before it declares the first change', async () => {
    put('content/content.yaml', 'mission: m');
    put(`${mission}/a.xml`, 'v1');
    await packages().create('export');
    put(`${mission}/a.xml`, 'v2');
    await stageLatest();

    const whenChanging: string[] = [];
    const saved = () => fs.readdirSync(at('packages')).filter((name) => name.endsWith('_before-import.tar.gz')).length;
    await packages().import(everything(true), new StoppedGame(true, () => whenChanging.push(`${saved()} saved, a.xml ${text(`${mission}/a.xml`)}`)));
    expect(whenChanging).toEqual(['1 saved, a.xml v2']);
    expect(text(`${mission}/a.xml`)).toBe('v1');
    const history = await packages().list();
    expect(history[0]!.manifest).toMatchObject({ label: 'before-import', automatic: true });
  });

  it('imports before the server is installed, and the first install keeps the imported mission', async () => {
    put('content/content.yaml', 'mission: m\nmods: [{ id: "1", name: a }]');
    put(`${mission}/init.c`, 'ours');
    put('install/profiles/Mod/settings.json', 'tuned');
    await packages().create('export');

    // A new instance: no server folder at all, the default content.
    fs.rmSync(at('install'), { recursive: true });
    fs.rmSync(at('content'), { recursive: true });
    expect(store().load().content.mission).toBe(DEFAULT_CONTENT.mission);
    const preview = await stageLatest();
    expect(preview).toMatchObject({
      mission: { from: DEFAULT_CONTENT.mission, to: 'm' },
      mods: { added: [{ id: '1', name: 'a' }], removed: [] },
      files: [
        { path: 'mpmissions/m/init.c', kind: 'added' },
        { path: 'profiles/Mod/settings.json', kind: 'added' },
      ],
      gameFiles: [],
    });

    await packages().import(everything(), new StoppedGame());
    expect(store().load().content).toMatchObject({ mission: 'm', mods: [{ id: '1', name: 'a' }] });
    expect(text('install/profiles/Mod/settings.json')).toBe('tuned');

    // The install delivers its own files; a mission of that name would not replace the imported one.
    await files().keepMission(async () => {
      expect(fs.existsSync(at(mission))).toBe(false);
      put('install/DayZServer', '');
      put(`${mission}/init.c`, 'from Steam');
    });
    expect(text(`${mission}/init.c`)).toBe('ours');
  });

  it('keeps the staged package as it is while it is imported', async () => {
    put('content/content.yaml', 'mission: m');
    put(`${mission}/a.xml`, 'v1');
    const { name } = await packages().create('export');
    const one = packages();
    await one.stage(one.fileOf(name));
    // A server whose stop takes a while.
    let stopped!: () => void;
    const server: Downtime = {
      cleanStop: true,
      whileStopped: async (_, task) => {
        await new Promise<void>((resolve) => (stopped = resolve));
        await task(() => {});
      },
    };
    const importing = one.import({ files: [], keepWorld: false }, server);
    await expect(one.stage(one.fileOf(name))).rejects.toThrow('being imported');
    await expect(one.stageUpload(Readable.from([Buffer.alloc(1)]))).rejects.toThrow('being imported');
    expect(() => one.discard()).toThrow('being imported');
    expect(() => one.check({ files: [], keepWorld: false })).toThrow('being imported');
    await expect(one.import({ files: [], keepWorld: false }, server)).rejects.toThrow('being imported');
    stopped();
    await importing;
    // Nothing is staged after the import, and a package that is still being staged is not at rest.
    expect(() => one.check({ files: [], keepWorld: false })).toThrow('No package is staged');
    const staging = one.stage(one.fileOf(name));
    expect(() => one.check({ files: [], keepWorld: false })).toThrow('being staged');
    await staging;
    one.discard();
  });

  it('carries the content as the store saves it, and takes the imported content to the store', async () => {
    // Written by hand: a comment, a key this version does not know, keys left out.
    put('content/content.yaml', '# by hand\nmission: m\nfuture: 1\nmods: [{ id: "1", name: a }]');
    const { name } = await packages().create('export');
    fs.mkdirSync(at('unpacked'));
    await tar('-xzf', packages().fileOf(name), ['-C', at('unpacked')]);
    const packed = text('unpacked/content.yaml');
    store().saveContent(store().load().content);
    expect(packed).toBe(text('content/content.yaml'));

    // An import replaces the content whatever revision anyone holds; a save based on that revision is refused afterwards.
    store().saveContent({ ...DEFAULT_CONTENT, mission: 'm', mods: [] });
    const { revisions } = store().load();
    await stageLatest();
    await packages().import({ files: [], keepWorld: false }, new StoppedGame());
    expect(text('content/content.yaml')).toBe(packed);
    expect(() => store().saveContent({ ...DEFAULT_CONTENT, mission: 'm' }, revisions.content)).toThrow('changed elsewhere');
  });

  it('imports over a content.yaml that is invalid on disk: the preview compares with the last valid version, the import repairs the file', async () => {
    const one = store();
    one.saveContent({ ...DEFAULT_CONTENT, mission: 'm', mods: [{ id: '1', name: 'a' }] });
    put(`${mission}/a.xml`, 'v1');
    const { name } = await packages(one).create('export');
    one.saveContent({ ...DEFAULT_CONTENT, mission: 'm', mods: [{ id: '2', name: 'b' }] });
    // The manager runs with this version, then the file breaks.
    expect(one.load().content.mods).toEqual([{ id: '2', name: 'b' }]);
    put('content/content.yaml', 'mission: [broken');
    expect(() => one.loadExact()).toThrow('content.yaml is not valid');

    const all = packages(one);
    const preview = await all.stage(all.fileOf(name));
    expect(preview.mods).toEqual({ added: [{ id: '1', name: 'a', title: 'a' }], removed: [{ id: '2', name: 'b', title: 'b' }], reordered: false });
    expect(all.preview()).toEqual(preview);
    await all.import({ files: [], keepWorld: false }, new StoppedGame());
    expect(one.loadExact().content.mods).toEqual([{ id: '1', name: 'a' }]);
    // What was saved before the import is what the manager ran with, not the broken file: it can be staged again.
    const [saved] = await all.list();
    expect(saved!.manifest).toMatchObject({ label: 'before-import', automatic: true });
    expect((await all.stage(all.fileOf(saved!.name))).mods.added).toEqual([{ id: '2', name: 'b', title: 'b' }]);
  });

  it('records an import that fails after it declared the change, and deletes nothing before the new files are in place', async () => {
    put('content/content.yaml', 'mission: m');
    put(`${mission}/a.xml`, 'v1');
    await packages().create('export');
    put(`${mission}/obsolete.xml`, 'not in the package');
    // A folder where the package has a file: the file cannot be put in place.
    fs.rmSync(at(`${mission}/a.xml`));
    put(`${mission}/a.xml/inner.xml`, 'in the way');
    await stageLatest();

    const game = new StoppedGame();
    await expect(packages().import(everything(), game)).rejects.toThrow();
    expect(game.ran).toEqual([{ operation: 'Importing config package', changing: true }]);
    expect(text(`${mission}/obsolete.xml`)).toBe('not in the package');
    expect(events.at(-1)).toMatch(/^operation-failed: Config package import failed: /);
  });

  it('changes nothing when the current configuration cannot be saved first; the package stays staged', async () => {
    put('content/content.yaml', 'mission: m');
    put(`${mission}/a.xml`, 'v1');
    await packages().create('export');
    put(`${mission}/a.xml`, 'v2');
    await stageLatest();
    const blocked = packages();
    const all = everything();
    // A file where the history goes: the before-import package cannot be written.
    fs.rmSync(at('packages'), { recursive: true });
    put('packages', 'in the way');

    const game = new StoppedGame();
    await expect(blocked.import(all, game)).rejects.toThrow();
    expect(game.ran).toEqual([{ operation: 'Importing config package', changing: false }]);
    expect(text(`${mission}/a.xml`)).toBe('v2');
    expect(blocked.preview()).toMatchObject({ files: [{ path: 'mpmissions/m/a.xml', kind: 'changed' }] });
    expect(events).toEqual([expect.stringMatching(/^operation-failed: Config package import failed: /)]);
  });

  it('refuses a package whose content.yaml a save would refuse', async () => {
    put('content/content.yaml', 'mission: m');
    const { manifest } = await packages().create('export');
    // A package put together by hand: no instance loads such a content.yaml, so none exports it.
    const stageWith = async (content: string) => {
      put('edited/manifest.json', JSON.stringify(manifest));
      put('edited/content.yaml', content);
      await tar('-czf', at('edited.tar.gz'), ['-C', at('edited'), 'manifest.json', 'content.yaml']);
      return packages().stage(at('edited.tar.gz'));
    };
    await expect(stageWith('mission: m\nmods: [{ id: "1", name: a }, { id: "2", name: a }]')).rejects.toThrow(
      'Not a valid config package: content.yaml is not valid: mods: Two mods have the folder name a',
    );
    await expect(stageWith('mission: m\nsettings: { hostname: x }')).rejects.toThrow('content.yaml is not valid: settings: hostname is written by the manager');
    await expect(stageWith('mission: "../m"')).rejects.toThrow('Not a valid config package: content.yaml is not valid: mission: ');
    expect(packages().preview()).toBeNull();
    // Keys this version does not know are no reason to refuse.
    expect((await stageWith('mission: m\nfuture: 1\nmods: [{ id: "1", name: a, future: 1 }]')).mods.added).toEqual([{ id: '1', name: 'a', title: 'a' }]);
  });

  it('prunes only the before-import packages; packages a person made stay until deleted', async () => {
    put('content/content.yaml', 'mission: m');
    const { manifest } = await packages().create('export');
    // 30 before-import packages, and a package a person made that is older than all of them.
    const write = async (name: string, fields: object) => {
      put(`${name}/manifest.json`, JSON.stringify({ ...manifest, ...fields }));
      put(`${name}/content.yaml`, 'mission: m');
      await tar('-czf', at(`${name}.tar.gz`), ['-C', at(name), 'manifest.json', 'content.yaml']);
    };
    await write('auto', { createdAt: '2020-01-01T00:00:00.000Z', label: 'before-import', automatic: true });
    await write('older', { createdAt: '2019-01-01T00:00:00.000Z', label: 'kept', automatic: false });
    for (let n = 10; n < 40; n++) fs.copyFileSync(at('auto.tar.gz'), at(`packages/2020-01-01_00-00-${n}_before-import.tar.gz`));
    fs.copyFileSync(at('older.tar.gz'), at('packages/2019-01-01_00-00-00_kept.tar.gz'));

    await stageLatest();
    await packages().import({ files: [], keepWorld: false }, new StoppedGame());
    const history = await packages().list();
    expect(history.filter((item) => item.manifest?.automatic)).toHaveLength(30);
    expect(history.map((item) => item.name)).not.toContain('2020-01-01_00-00-10_before-import.tar.gz');
    expect(history.filter((item) => !item.manifest?.automatic).map((item) => item.manifest?.label)).toEqual(['export', 'kept']);
  });

  it('moves the world to a renamed mission on the same map, and leaves it on another map', async () => {
    put('content/content.yaml', 'mission: custom.sahrani');
    await packages().create('renamed');
    put('content/content.yaml', 'mission: dayzOffline.enoch');
    await packages().create('other map');

    put('content/content.yaml', 'mission: empty.sahrani');
    put('install/mpmissions/empty.sahrani/storage_1/players.db', 'world');
    put('install/mpmissions/dayzOffline.enoch/init.c', '');
    const history = await packages().list();
    const [renamed, otherMap] = ['renamed', 'other map'].map((label) => history.find((item) => item.manifest?.label === label));

    expect((await packages().stage(packages().fileOf(otherMap!.name))).mission).toEqual({ from: 'empty.sahrani', to: 'dayzOffline.enoch', sameMap: false });
    expect((await packages().stage(packages().fileOf(renamed!.name))).mission).toEqual({ from: 'empty.sahrani', to: 'custom.sahrani', sameMap: true });
    await packages().import({ files: [], keepWorld: true }, new StoppedGame());
    expect(text('install/mpmissions/custom.sahrani/storage_1/players.db')).toBe('world');
    expect(fs.existsSync(at('install/mpmissions/empty.sahrani/storage_1'))).toBe(false);
    expect(events.at(-1)).toBe('imported: Config package "renamed" from Dev imported, world moved to custom.sahrani');

    await packages().stage(packages().fileOf(otherMap!.name));
    await packages().import({ files: [], keepWorld: true }, new StoppedGame());
    expect(store().load().content.mission).toBe('dayzOffline.enoch');
    expect(fs.existsSync(at('install/mpmissions/dayzOffline.enoch/storage_1'))).toBe(false);
  });

  it('leaves the world where it is without keepWorld, or when the new mission has a world of its own', async () => {
    put('content/content.yaml', 'mission: custom.sahrani');
    const { name } = await packages().create('renamed');
    const current = 'install/mpmissions/empty.sahrani';
    const target = 'install/mpmissions/custom.sahrani';
    put('content/content.yaml', 'mission: empty.sahrani');
    put(`${current}/storage_1/players.db`, 'world');

    await packages().stage(packages().fileOf(name));
    await packages().import({ files: [], keepWorld: false }, new StoppedGame());
    expect(text(`${current}/storage_1/players.db`)).toBe('world');
    expect(fs.existsSync(at(`${target}/storage_1`))).toBe(false);
    expect(events.at(-1)).toBe('imported: Config package "renamed" from Dev imported');

    put('content/content.yaml', 'mission: empty.sahrani');
    put(`${target}/storage_1/players.db`, 'its own world');
    await packages().stage(packages().fileOf(name));
    await packages().import({ files: [], keepWorld: true }, new StoppedGame());
    expect(text(`${current}/storage_1/players.db`)).toBe('world');
    expect(text(`${target}/storage_1/players.db`)).toBe('its own world');
    expect(events.at(-1)).toBe('imported: Config package "renamed" from Dev imported');
  });

  it('records a world that cannot be moved as a failed import, and keeps the package staged', async () => {
    put('content/content.yaml', 'mission: custom.sahrani');
    const { name } = await packages().create('renamed');
    put('content/content.yaml', 'mission: empty.sahrani');
    put('install/mpmissions/empty.sahrani/storage_1/players.db', 'world');
    await packages().stage(packages().fileOf(name));
    // A file where the new mission folder goes: the world cannot be moved there.
    put('install/mpmissions/custom.sahrani', 'in the way');

    await expect(packages().import({ files: [], keepWorld: true }, new StoppedGame())).rejects.toThrow();
    // The content is taken over by then; the move is what failed.
    expect(store().load().content.mission).toBe('custom.sahrani');
    expect(text('install/mpmissions/empty.sahrani/storage_1/players.db')).toBe('world');
    expect(events.at(-1)).toMatch(/^operation-failed: Config package import failed: /);
    expect(packages().preview()).not.toBeNull();
  });

  it('makes no package while the mission is set aside for a game update', async () => {
    put('content/content.yaml', 'mission: m');
    put(`${mission}/init.c`, 'ours');
    await files().keepMission(async () => {
      await expect(packages().create('export')).rejects.toMatchObject({ status: 409, message: 'The game is being updated, try again in a moment' });
    });
    expect(await packages().list()).toEqual([]);
  });

  it('deletes no package while one is being staged', async () => {
    put('content/content.yaml', 'mission: m');
    const { name } = await packages().create('export');
    const one = packages();
    const staging = one.stage(one.fileOf(name));
    expect(() => one.remove(name)).toThrow('being staged');
    await staging;
    one.remove(name);
    expect(await one.list()).toEqual([]);
  });

  it('rejects packages without a manifest and anything else that is not a package', async () => {
    store().load();
    put('old/content.yaml', 'mission: m');
    put('old/files/mpmissions/m/a.xml', 'old');
    await tar('-czf', at('old.tar.gz'), ['-C', at('old'), 'content.yaml', 'files']);
    await expect(packages().stage(at('old.tar.gz'))).rejects.toThrow('manifest.json is missing');

    await expect(packages().stageUpload(Readable.from([Buffer.from('not an archive')]))).rejects.toThrow('Not a valid config package');
    put('bad/content.yaml', 'mission: m');
    put('bad/serverDZ.cfg', 'not part of a package');
    await tar('-czf', at('bad.tar.gz'), ['-C', at('bad'), 'content.yaml', 'serverDZ.cfg']);
    await expect(packages().stage(at('bad.tar.gz'))).rejects.toThrow('serverDZ.cfg: not expected here');
    expect(packages().preview()).toBeNull();
  });

  it('survives what the game changes while it stops: a file to remove that is gone, a file to change that it rewrote', async () => {
    put('content/content.yaml', 'mission: m');
    put(`${mission}/a.xml`, 'v1');
    await packages().create('export');
    put(`${mission}/a.xml`, 'v2');
    put(`${mission}/written-by-a-mod.json`, 'not in the package');
    await stageLatest();

    const stopping = () => {
      fs.rmSync(at(`${mission}/written-by-a-mod.json`));
      put(`${mission}/a.xml`, 'v3');
    };
    await packages().import(everything(), new StoppedGame(true, stopping));
    expect(text(`${mission}/a.xml`)).toBe('v1');
    expect(events).toEqual(['imported: Config package "export" from Dev imported']);
  });

  it("leaves the game's own cache and profile out of a package, and takes neither from a package that has them", async () => {
    put('content/content.yaml', 'mission: m');
    put('install/profiles/Mod/players/player-1.json', 'a mod keeps data next to its settings: part of the configuration');
    put('install/profiles/DataCache/cache.ch', 'cache');
    put('install/profiles/users/Server/DayZ.cfg', 'profile');
    const { name } = await packages().create('export');
    expect((await entriesOf(packages().fileOf(name))).filter((entry) => entry.startsWith('files/') && entry.includes('.'))).toEqual([
      'files/profiles/Mod/players/player-1.json',
    ]);

    // A package of a version that still carried them, here put in by hand.
    fs.mkdirSync(at('older'));
    await tar('-xzf', packages().fileOf(name), ['-C', at('older')]);
    put('older/files/profiles/DataCache/cache.ch', 'the cache of another server');
    put('older/files/profiles/users/Survivor/profile.vars.DayZProfile', 'the profile of another server');
    await tar('-czf', at('older.tar.gz'), ['-C', at('older'), 'manifest.json', 'content.yaml', 'files']);
    expect((await packages().stage(at('older.tar.gz'))).files).toEqual([]);
    expect(() => packages().check({ files: ['profiles/DataCache/cache.ch'], keepWorld: false })).toThrow('not a change of this package');
  });

  it("names the game's own mission files after the stock missions that are installed, the current one aside", async () => {
    put('content/content.yaml', 'mission: dayzOffline.enoch');
    put('install/mpmissions/dayzOffline.enoch/expansion/settings.json', 'what a mod added to the mission in use');
    await packages().create('export');
    expect((await stageLatest()).gameFiles).toEqual([]);

    put('install/mpmissions/dayzOffline.chernarusplus/init.c', '');
    put('install/mpmissions/dayzOffline.chernarusplus/db/types.xml', '');
    put('install/mpmissions/dayzOffline.chernarusplus/storage_1/players.db', 'a world is not a mission file');
    put('install/mpmissions/dayzOffline.sakhal/cfgweather.xml', '');
    expect(packages().preview()!.gameFiles).toEqual(['cfgweather.xml', 'db', 'init.c']);
  });

  it('leaves native code out of a package and refuses a package that carries it', async () => {
    put('content/content.yaml', 'mission: m');
    put('install/profiles/Mod/config.json', '{}');
    put('install/profiles/Mod/loader.so', 'native');
    const { name } = await packages().create('export');
    expect((await entriesOf(packages().fileOf(name))).filter((entry) => entry.includes('loader'))).toEqual([]);

    // The same package with the library put in by hand.
    fs.mkdirSync(at('native'));
    await tar('-xzf', packages().fileOf(name), ['-C', at('native')]);
    put('native/files/profiles/Mod/loader.so', 'native');
    await tar('-czf', at('native.tar.gz'), ['-C', at('native'), 'manifest.json', 'content.yaml', 'files']);
    await expect(packages().stage(at('native.tar.gz'))).rejects.toThrow('files/profiles/Mod/loader.so: not expected here');
  });
});
