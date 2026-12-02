import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it } from 'vitest';
import { scanTar, tar } from '../archives.js';
import { Packages } from '../packages.js';
import { renderServerCfg } from '../server/cfg.js';
import type { Downtime } from '../server/controller.js';
import { ConfigFiles } from './files.js';
import { DEFAULT_CONTENT, DEFAULT_INSTANCE } from './defaults.js';
import { ConfigStore, readContent } from './store.js';

let root: string;
const at = (file: string) => path.join(root, file);
const put = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(at(file)), { recursive: true });
  fs.writeFileSync(at(file), content);
};
const text = (file: string) => fs.readFileSync(at(file), 'utf8');

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'dzm-'));
});

describe('ConfigStore', () => {
  const store = () => new ConfigStore(at('instance.yaml'), at('content/content.yaml'));

  it('creates both files from the defaults on first use', () => {
    expect(store().load()).toMatchObject({ instance: DEFAULT_INSTANCE, content: DEFAULT_CONTENT });
    expect(fs.existsSync(at('instance.yaml'))).toBe(true);
    expect(fs.existsSync(at('content/content.yaml'))).toBe(true);
  });

  it('saves instance and content separately and fills missing keys from the defaults', () => {
    store().saveInstance({ ...DEFAULT_INSTANCE, name: 'Sahrani' });
    store().saveContent({ ...DEFAULT_CONTENT, mods: [{ id: '123', name: 'sahrani' }] });
    put('instance.yaml', 'name: Just the name\n');
    const { instance, content } = store().load();
    expect(instance).toEqual({ ...DEFAULT_INSTANCE, name: 'Just the name' });
    expect(content.mods).toEqual([{ id: '123', name: 'sahrani' }]);
  });

  it('drops settings of instance.yaml it does not know when reading, and from the file with the next save', () => {
    put('instance.yaml', 'name: Old\nretired: { url: "" }\n');
    const { instance } = store().load();
    expect(instance).toEqual({ ...DEFAULT_INSTANCE, name: 'Old' });
    store().saveInstance(instance);
    expect(text('instance.yaml')).not.toContain('retired');
    expect(() => store().saveInstance({ ...instance, retired: {} })).toThrow();
  });

  it('rejects invalid values', () => {
    expect(() => store().saveInstance({ ...DEFAULT_INSTANCE, restart: { ...DEFAULT_INSTANCE.restart, times: ['25:00'] } })).toThrow();
    expect(() => store().saveContent({ ...DEFAULT_CONTENT, mods: [{ id: 'abc', name: 'x' }] })).toThrow();
  });

  it('ignores keys of content.yaml it does not know, but still validates known ones', () => {
    put('content/content.yaml', 'mission: empty.sahrani\nseedOnly: [profiles/]\nmods:\n  - { id: "1", name: a, future: true }\n');
    expect(readContent(at('content/content.yaml'))).toEqual({ ...DEFAULT_CONTENT, mission: 'empty.sahrani', mods: [{ id: '1', name: 'a' }] });
    put('content/content.yaml', 'mission: "../x"\nfuture: 1\n');
    expect(() => readContent(at('content/content.yaml'))).toThrow();
  });

  it('accepts only mission folder names that stay one folder', () => {
    for (const mission of ['.', '..', '...', '.hidden', 'trailing.', 'a..b', 'a/b', '']) {
      expect(() => store().saveContent({ ...DEFAULT_CONTENT, mission }), mission).toThrow();
    }
    for (const mission of ['empty.sahrani', 'dayzOffline.chernarusplus', 'my_mission-2']) {
      expect(store().saveContent({ ...DEFAULT_CONTENT, mission }).mission).toBe(mission);
    }
  });
});

describe('renderServerCfg', () => {
  it('writes settings, managed values and the mission', () => {
    const cfg = renderServerCfg(
      {
        instance: { ...DEFAULT_INSTANCE, name: 'My "best" server', password: 'join' },
        content: { ...DEFAULT_CONTENT, settings: { disableVoN: 0, motd: ['a', 'b'], hostname: 'ignored' } },
      },
      2305,
      'secret',
    );
    expect(cfg).toContain('hostname = "My ""best"" server";');
    expect(cfg).toContain('password = "join";');
    expect(cfg).toContain('passwordAdmin = "secret";');
    expect(cfg).toContain('steamQueryPort = 2305;');
    expect(cfg).toContain('disableVoN = 0;');
    expect(cfg).toContain('motd[] = {"a", "b"};');
    expect(cfg).toContain('template = "dayzOffline.chernarusplus";');
    expect(cfg).not.toContain('ignored');
  });
});

describe('ConfigFiles', () => {
  const files = () => new ConfigFiles(at('install'), () => 'm');
  const exists = (file: string) => fs.existsSync(at(file));

  it('reads and writes the current mission in place on the server', () => {
    put('install/mpmissions/m/types.xml', 'stock');
    put('install/mpmissions/m/expansion/settings/General.json', '{"v":1}');
    put('install/mpmissions/other/types.xml', 'another mission');
    put('install/serverDZ.cfg', 'outside');
    expect(files().list()).toEqual([
      { path: 'mpmissions/m/expansion/settings/General.json', size: 7, editable: true },
      { path: 'mpmissions/m/types.xml', size: 5, editable: true },
    ]);
    files().write('mpmissions/m/types.xml', 'edited');
    files().write('mpmissions/m/db/new.xml', 'new');
    expect(text('install/mpmissions/m/types.xml')).toBe('edited');
    expect(text('install/mpmissions/m/db/new.xml')).toBe('new');

    // A file a mod writes at runtime is read as it is.
    put('install/mpmissions/m/expansion/settings/General.json', '{"v":2,"upgraded":true}');
    expect(files().read('mpmissions/m/expansion/settings/General.json')).toBe('{"v":2,"upgraded":true}');
    expect(files().text('mpmissions/m/expansion/settings/General.json')).toBe('{"v":2,"upgraded":true}');
    // Other missions only as reference.
    expect(files().text('mpmissions/other/types.xml')).toBe('another mission');
    expect(() => files().write('mpmissions/other/types.xml', 'x')).toThrow();
  });

  it('reads, writes and deletes profiles/ files on the server', () => {
    put('install/profiles/PermissionsFramework/roles.json', '{}');
    expect(files().list().map((file) => file.path)).toEqual(['profiles/PermissionsFramework/roles.json']);
    files().write('profiles/PermissionsFramework/roles.json', '{"admin":1}');
    files().write('profiles/New/config.json', '{}');
    expect(text('install/profiles/PermissionsFramework/roles.json')).toBe('{"admin":1}');
    expect(exists('install/profiles/New/config.json')).toBe(true);

    files().remove('profiles/New/config.json');
    expect(exists('install/profiles/New')).toBe(false);
    expect(() => files().remove('profiles/New/config.json')).toThrow('not found');
  });

  it('hides runtime data and refuses paths outside the configuration', () => {
    put('install/profiles/server.log', 'noise');
    put('install/profiles/DayZServer_x64.RPT', 'noise');
    put('install/mpmissions/m/storage_1/players.db', 'db');
    put('install/mpmissions/m/init.c', '');
    expect(files().list().map((file) => file.path)).toEqual(['mpmissions/m/init.c']);
    expect(() => files().read('profiles/server.log')).toThrow();
    expect(() => files().write('mpmissions/m/storage_1/x.json', '{}')).toThrow();
    expect(() => files().write('mpmissions/other/types.xml', 'x')).toThrow();
    expect(() => files().write('serverDZ.cfg', 'x')).toThrow();
    expect(() => files().write('profiles/../serverDZ.cfg', 'x')).toThrow();
    expect(() => files().write('../../escape.json', 'x')).toThrow();
  });

  it('deletes and moves mission files, keeping the mission folder', () => {
    put('install/mpmissions/m/extra/a.xml', 'a');
    put('install/mpmissions/m/b.xml', 'b');
    files().move('mpmissions/m/extra/a.xml', 'mpmissions/m/mods/x/a.xml');
    expect(text('install/mpmissions/m/mods/x/a.xml')).toBe('a');
    expect(exists('install/mpmissions/m/extra')).toBe(false);
    expect(() => files().move('mpmissions/m/b.xml', 'profiles/b.xml')).toThrow('Only mission files');

    files().remove('mpmissions/m/b.xml');
    files().remove('mpmissions/m/mods/x/a.xml');
    expect(files().list()).toEqual([]);
    expect(exists('install/mpmissions/m')).toBe(true);
    expect(() => files().remove('mpmissions/m/b.xml')).toThrow('not found');
  });

  describe('game updates', () => {
    const mission = 'install/mpmissions/m';
    /** What SteamCMD does to a stock mission of the same name: rewrites, adds and deletes files. */
    const update = async () => {
      put(`${mission}/db/types.xml`, 'shipped');
      put(`${mission}/shipped-new.xml`, 'new in this build');
      fs.rmSync(at(`${mission}/init.c`), { force: true });
    };
    const before = () => {
      put(`${mission}/db/types.xml`, 'ours');
      put(`${mission}/init.c`, 'ours');
      put(`${mission}/storage_1/players.db`, 'world');
    };
    const state = () => Object.fromEntries(walkFiles(at(mission)).map((file) => [file, text(`${mission}/${file}`)]));
    const walkFiles = (dir: string): string[] =>
      fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).replaceAll('\\', '/')).sort();

    it('keep the mission folder as it was, whatever the update delivered there', async () => {
      before();
      const expected = state();
      const f = files();
      await f.keepMission(async () => {
        expect(() => f.write('mpmissions/m/init.c', 'x')).toThrow('being updated');
        await update();
      });
      expect(state()).toEqual(expected);
      expect(exists('install/mpmissions.aside')).toBe(false);
    });

    it('puts the mission folder back on boot after an interrupted update, and before the next update', async () => {
      before();
      const expected = state();
      /** The state a manager leaves behind that stops while SteamCMD runs. */
      const interrupted = async () => {
        fs.mkdirSync(at('install/mpmissions.aside'));
        fs.renameSync(at(mission), at('install/mpmissions.aside/m'));
        await update();
      };

      await interrupted();
      expect(files().putBackMission()).toEqual(['m']);
      expect(state()).toEqual(expected);
      expect(files().putBackMission()).toEqual([]);

      await interrupted();
      await files().keepMission(async () => {});
      expect(state()).toEqual(expected);
    });

    it('use the delivered mission on a first install', async () => {
      await files().keepMission(async () => put(`${mission}/init.c`, 'shipped'));
      expect(text(`${mission}/init.c`)).toBe('shipped');
    });
  });

  it('does not follow symbolic links below profiles/ or the mission', () => {
    put('outside/secret.json', '{"secret":1}');
    put('install/profiles/real.json', '{}');
    // A junction needs no privileges on Windows; elsewhere it is a plain directory link.
    fs.symlinkSync(at('outside'), at('install/profiles/link'), 'junction');
    fs.mkdirSync(at('install/mpmissions/m'), { recursive: true });
    fs.symlinkSync(at('outside'), at('install/mpmissions/m/db'), 'junction');

    expect(files().read('profiles/real.json')).toBe('{}');
    expect(() => files().read('profiles/link/secret.json')).toThrow('symbolic links are not followed');
    expect(() => files().write('profiles/link/secret.json', '{}')).toThrow('symbolic links are not followed');
    expect(() => files().write('profiles/link/new/file.json', '{}')).toThrow('symbolic links are not followed');
    expect(() => files().remove('profiles/link/secret.json')).toThrow('symbolic links are not followed');
    expect(() => files().read('mpmissions/m/db/secret.json')).toThrow('symbolic links are not followed');
    expect(text('outside/secret.json')).toBe('{"secret":1}');
    expect(files().list().map((file) => file.path)).toEqual(['profiles/real.json']);
  });

  it('lists the mission folders on the server', () => {
    expect(files().missions()).toEqual([]);
    put('install/mpmissions/dayzOffline.enoch/init.c', '');
    put('install/mpmissions/empty.sahrani/init.c', '');
    put('install/mpmissions/readme.txt', '');
    expect(files().missions()).toEqual(['dayzOffline.enoch', 'empty.sahrani']);
  });
});

describe('Packages', () => {
  const store = () => new ConfigStore(at('instance.yaml'), at('content/content.yaml'));
  const files = () => new ConfigFiles(at('install'), () => store().load().content.mission);
  let events: string[];
  const packages = () =>
    new Packages({
      contentDir: at('content'),
      serverDir: at('install'),
      files: files(),
      dir: at('packages'),
      stagingDir: at('staging'),
      origin: () => ({ instance: 'Dev', mission: store().load().content.mission, gameBuild: '100', mods: [{ id: '1', name: 'cf', title: 'CF' }] }),
      managerVersion: '1.2.3',
      record: (type, line) => events.push(`${type}: ${line}`),
    });
  const mission = 'install/mpmissions/m';
  const stageLatest = async () => packages().stage(packages().fileOf((await packages().list())[0]!.name));

  /** Runs the task like the controller: stops a running game, starts it again only after success. */
  const fakeServer = (running: boolean) => {
    const steps: string[] = [];
    const server: Downtime = {
      async whileStopped(activity, task) {
        if (running) steps.push('stop');
        steps.push(activity);
        await task();
        if (running) steps.push('start');
      },
      cleanEnd: true,
    };
    return { server, steps };
  };

  beforeEach(() => {
    events = [];
  });

  it('writes a manifest as the first entry and lists packages with it', async () => {
    put('content/content.yaml', 'mission: m');
    const created = await packages().create('export');
    expect(created.manifest).toMatchObject({ format: 1, label: 'export', automatic: false, instance: 'Dev', managerVersion: '1.2.3', mission: 'm', gameBuild: '100' });
    const entries: string[] = [];
    await scanTar(packages().fileOf(created.name), (entry) => void entries.push(entry.path));
    expect(entries[0]).toBe('manifest.json');
    expect((await packages().list()).map((item) => item.manifest?.label)).toEqual(['export']);
  });

  it('shows in detail what applying would change, and takes only the chosen profiles/ files', async () => {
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
      files: { added: ['mpmissions/m/c.xml'], changed: ['mpmissions/m/b.xml'], removed: ['mpmissions/m/d.xml'] },
      profiles: { added: ['profiles/Mod/kept.json', 'profiles/Other/new.json'], changed: ['profiles/Mod/roles.json'] },
    });
    expect(packages().compare('mpmissions/m/b.xml')).toEqual({ current: 'new', package: 'old' });
    expect(packages().compare('profiles/Mod/roles.json')).toEqual({ current: 'v2', package: 'v1' });
    expect(() => packages().compare('../instance.yaml')).toThrow('Invalid path');
    expect(() => packages().apply({ profiles: ['profiles/server.log'], keepWorld: false }, fakeServer(false).server)).toThrow('not a profiles/ file');

    const { server, steps } = fakeServer(false);
    await packages().apply({ profiles: ['profiles/Mod/kept.json'], keepWorld: false }, server);
    expect(steps).toEqual(['Applying config package']);
    expect(text(`${mission}/b.xml`)).toBe('old');
    expect(text(`${mission}/c.xml`)).toBe('only in package');
    expect(fs.existsSync(at(`${mission}/d.xml`))).toBe(false);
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
    const entries: string[] = [];
    await scanTar(packages().fileOf(created.name), (entry) => void entries.push(entry.path));
    expect(entries.filter((entry) => entry.includes('.'))).toEqual(['manifest.json', 'content.yaml', 'files/mpmissions/m/expansion/settings/General.json']);
  });

  it('applies while the game runs as one operation: stop, save the current configuration, apply, start', async () => {
    put('content/content.yaml', 'mission: m');
    put(`${mission}/a.xml`, 'v1');
    await packages().create('export');
    put(`${mission}/a.xml`, 'v2');
    await stageLatest();

    const { server, steps } = fakeServer(true);
    await packages().apply({ profiles: [], keepWorld: true }, server);
    expect(steps).toEqual(['stop', 'Applying config package', 'start']);
    expect(text(`${mission}/a.xml`)).toBe('v1');
    const history = await packages().list();
    expect(history[0]!.manifest).toMatchObject({ label: 'before-import', automatic: true });
  });

  it('prunes only the automatic snapshots; packages a person made stay until deleted', async () => {
    put('content/content.yaml', 'mission: m');
    const { manifest } = await packages().create('export');
    // 30 automatic snapshots, and a package of an older version (no `automatic`) older than all of them.
    const { automatic: _, ...withoutField } = manifest!;
    const write = async (name: string, fields: object) => {
      put(`${name}/manifest.json`, JSON.stringify({ ...withoutField, ...fields }));
      put(`${name}/content.yaml`, 'mission: m');
      await tar('-czf', at(`${name}.tar.gz`), ['-C', at(name), 'manifest.json', 'content.yaml']);
    };
    await write('auto', { createdAt: '2020-01-01T00:00:00.000Z', label: 'before-import', automatic: true });
    await write('older', { createdAt: '2019-01-01T00:00:00.000Z', label: 'kept' });
    for (let n = 10; n < 40; n++) fs.copyFileSync(at('auto.tar.gz'), at(`packages/2020-01-01_00-00-${n}_before-import.tar.gz`));
    fs.copyFileSync(at('older.tar.gz'), at('packages/2019-01-01_00-00-00_kept.tar.gz'));

    await stageLatest();
    await packages().apply({ profiles: [], keepWorld: false }, fakeServer(false).server);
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
    await packages().apply({ profiles: [], keepWorld: true }, fakeServer(false).server);
    expect(text('install/mpmissions/custom.sahrani/storage_1/players.db')).toBe('world');
    expect(fs.existsSync(at('install/mpmissions/empty.sahrani/storage_1'))).toBe(false);
    expect(events.at(-1)).toBe('imported: Config package "renamed" from Dev imported, world moved to custom.sahrani');

    await packages().stage(packages().fileOf(otherMap!.name));
    await packages().apply({ profiles: [], keepWorld: true }, fakeServer(false).server);
    expect(store().load().content.mission).toBe('dayzOffline.enoch');
    expect(fs.existsSync(at('install/mpmissions/dayzOffline.enoch/storage_1'))).toBe(false);
  });

  it('accepts packages of older versions without a manifest, and rejects anything else', async () => {
    store().load();
    put('old/content.yaml', 'mission: m');
    put('old/files/mpmissions/m/a.xml', 'old');
    fs.mkdirSync(at('packages'), { recursive: true });
    await tar('-czf', at('packages/2020-01-01_00-00-00.tar.gz'), ['-C', at('old'), 'content.yaml', 'files']);
    const preview = await packages().stage(packages().fileOf('2020-01-01_00-00-00.tar.gz'));
    expect(preview.manifest).toBeNull();
    expect(preview.files.added).toEqual(['mpmissions/m/a.xml']);

    await expect(packages().stageUpload(Readable.from([Buffer.from('not an archive')]))).rejects.toThrow('Not a valid config package');
    put('bad/content.yaml', 'mission: m');
    put('bad/serverDZ.cfg', 'not part of a package');
    await tar('-czf', at('bad.tar.gz'), ['-C', at('bad'), 'content.yaml', 'serverDZ.cfg']);
    await expect(packages().stage(at('bad.tar.gz'))).rejects.toThrow('serverDZ.cfg: not expected here');
    expect(packages().preview()).toBeNull();
  });
});
