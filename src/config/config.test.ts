import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { testFolder } from '../testing.js';
import { DEFAULT_CONTENT, DEFAULT_INSTANCE } from './defaults.js';
import { ConfigFiles, MAX_EDIT_BYTES } from './files.js';
import { ConfigStore, readContent } from './store.js';

const { at, put, text, exists } = testFolder();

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

  it('fills missing keys and drops unknown ones at every level when reading, but saves only valid settings', () => {
    put('instance.yaml', 'name: Nested\nrestart: { times: ["06:00"], retired: 1 }\nmessages: { recurring: [{ text: Hi, everyMinutes: 5, enabled: true, colour: red }] }\n');
    const { instance } = store().load();
    expect(instance.restart).toEqual({ ...DEFAULT_INSTANCE.restart, times: ['06:00'] });
    expect(instance.messages).toEqual({ welcome: '', recurring: [{ text: 'Hi', everyMinutes: 5, enabled: true }] });
    expect(() => store().saveInstance({ ...instance, restart: { ...instance.restart, retired: 1 } })).toThrow();
    expect(() => store().saveContent({ ...DEFAULT_CONTENT, future: 1 })).toThrow();
  });

  it('parses a file again only once it changed on disk, and hands out copies', () => {
    const config = store();
    config.load().instance.restart.times.push('12:00');
    expect(config.load().instance.restart.times).toEqual(DEFAULT_INSTANCE.restart.times);
    put('instance.yaml', 'name: Edited by hand\n');
    expect(config.load().instance.name).toBe('Edited by hand');
  });

  it('ignores keys of content.yaml it does not know, but still validates known ones', () => {
    put('content/content.yaml', 'mission: empty.sahrani\nretired: [profiles/]\nmods:\n  - { id: "1", name: a, future: true }\n');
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

describe('ConfigFiles', () => {
  const files = () => new ConfigFiles(at('install'), () => 'm');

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
    expect(() => files().text('mpmissions/../serverDZ.cfg')).toThrow('not a config file');
  });

  it('reads only text files within the edit limit, from the current or another mission alike', () => {
    put('install/mpmissions/other/big.xml', 'x'.repeat(MAX_EDIT_BYTES + 1));
    put('install/mpmissions/m/world.bin', 'binary');
    expect(() => files().text('mpmissions/other/big.xml')).toThrow('too large or not a text file');
    expect(() => files().read('mpmissions/m/world.bin')).toThrow('too large or not a text file');
    expect(files().text('mpmissions/other/missing.xml')).toBeNull();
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
