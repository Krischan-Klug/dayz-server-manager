import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONTENT, DEFAULT_INSTANCE } from '../shared/defaults.js';
import { testFolder } from '../testing.js';
import { ConfigFiles, MAX_EDIT_BYTES } from './files.js';
import { ConfigStore, readContent } from './store.js';

const { at, put, text, exists } = testFolder();

describe('ConfigStore', () => {
  const store = () => new ConfigStore(at('instance.yaml'), at('content/content.yaml'), () => {});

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

  it('refuses what the UI refuses: mods twice, entries the manager writes, line breaks in serverDZ.cfg values', () => {
    const saved = (content: object) => () => store().saveContent({ ...DEFAULT_CONTENT, ...content });
    expect(saved({ mods: [{ id: '1', name: 'a' }], serverMods: [{ id: '1', name: 'b' }] })).toThrow('Workshop id 1');
    expect(saved({ mods: [{ id: '1', name: 'a' }, { id: '2', name: 'a' }] })).toThrow('folder name a');
    expect(saved({ settings: { Hostname: 'x' } })).toThrow('Hostname is written by the manager');
    expect(saved({ settings: { motd: 'a', MOTD: 'b' } })).toThrow('MOTD is set twice');
    expect(saved({ settings: { motd: ['a', 'b\nclass Missions {};'] } })).toThrow('line breaks');
    expect(() => store().saveInstance({ ...DEFAULT_INSTANCE, name: 'a\nb' })).toThrow('Line breaks');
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

  it('goes on with the last valid version of a file broken on disk, says so once, and names the problem to the config page', () => {
    const logs: string[] = [];
    const config = new ConfigStore(at('instance.yaml'), at('content/content.yaml'), (line) => logs.push(line));
    put('instance.yaml', 'name: Good\n');
    expect(config.load().instance.name).toBe('Good');

    put('instance.yaml', 'name: Good\nmaxPlayers: 500\n');
    expect(config.load().instance.name).toBe('Good');
    expect(config.load().instance.maxPlayers).toBe(DEFAULT_INSTANCE.maxPlayers);
    expect(logs).toEqual([expect.stringMatching(/^instance\.yaml is not valid: maxPlayers: .+ Its last valid version is used until it is fixed\.$/)]);
    expect(() => config.loadExact()).toThrow(expect.objectContaining({ status: 422, message: expect.stringMatching(/^instance\.yaml is not valid: maxPlayers/) }));
    // A save based on the version shown before is stale now.
    expect(() => config.saveInstance(config.load().instance, config.load().revisions.instance)).toThrow(expect.objectContaining({ status: 409 }));

    put('instance.yaml', 'name: Fixed\n');
    expect(config.loadExact().instance.name).toBe('Fixed');
    // Without any valid version yet, there is nothing to go on with.
    put('content/content.yaml', 'mission: [broken');
    expect(() => new ConfigStore(at('instance.yaml'), at('content/content.yaml'), () => {}).load()).toThrow('content.yaml is not valid');
  });

  it('reads a file again after a change that keeps its size and modification time', () => {
    const config = store();
    put('instance.yaml', 'name: AAAA\n');
    const { mtime } = fs.statSync(at('instance.yaml'));
    expect(config.load().instance.name).toBe('AAAA');
    fs.writeFileSync(at('instance.yaml'), 'name: BBBB\n');
    fs.utimesSync(at('instance.yaml'), mtime, mtime);
    expect(config.load().instance.name).toBe('BBBB');
  });

  it('ignores keys of content.yaml it does not know, but still validates known ones', () => {
    put('content/content.yaml', 'mission: empty.sahrani\nretired: [profiles/]\nmods:\n  - { id: "1", name: a, future: true }\n');
    expect(readContent(at('content/content.yaml'))).toEqual({ ...DEFAULT_CONTENT, mission: 'empty.sahrani', mods: [{ id: '1', name: 'a' }] });
    put('content/content.yaml', 'mission: "../x"\nfuture: 1\n');
    expect(() => readContent(at('content/content.yaml'))).toThrow();
  });

  it('holds a content.yaml it reads to what a save accepts, and names what to fix', () => {
    const read = (yaml: string) => () => {
      put('content/content.yaml', yaml);
      return readContent(at('content/content.yaml'));
    };
    expect(read('mods: [{ id: "1", name: a }]\nserverMods: [{ id: "1", name: b }]')).toThrow('content.yaml is not valid: mods: Two mods have the Workshop id 1');
    expect(read('mods: [{ id: "1", name: a }, { id: "2", name: a }]')).toThrow('content.yaml is not valid: mods: Two mods have the folder name a');
    expect(read('settings: { Hostname: x }')).toThrow('content.yaml is not valid: settings: Hostname is written by the manager');
    expect(read('settings: { motd: a, MOTD: b }')).toThrow('content.yaml is not valid: settings: MOTD is set twice');
    expect(read('settings: { motd: ["a\\nb"] }')).toThrow('content.yaml is not valid: settings: motd: line breaks are not allowed');
    expect(read('mods: [{ id: "1" }]')).toThrow('content.yaml is not valid: mods.0.name: ');
    expect(read('- not\n- settings')).toThrow('content.yaml is not valid: file: ');
    expect(read('')()).toEqual(DEFAULT_CONTENT);
  });

  it('treats a hand edit that breaks a rule across keys like any other invalid file', () => {
    const logs: string[] = [];
    const config = new ConfigStore(at('instance.yaml'), at('content/content.yaml'), (line) => logs.push(line));
    config.saveContent({ ...DEFAULT_CONTENT, mods: [{ id: '1', name: 'a' }] });
    expect(config.load().content.mods).toEqual([{ id: '1', name: 'a' }]);

    const problem = 'content.yaml is not valid: mods: Two mods have the folder name a';
    put('content/content.yaml', 'mods: [{ id: "1", name: a }, { id: "2", name: a }]\n');
    expect(config.load().content.mods).toEqual([{ id: '1', name: 'a' }]);
    expect(logs).toEqual([`${problem}. Its last valid version is used until it is fixed.`]);
    expect(() => config.loadExact()).toThrow(expect.objectContaining({ status: 422, message: problem }));
    // A manager that starts while the file is like this has no valid version to go on with.
    expect(() => store().load()).toThrow(expect.objectContaining({ status: 422, message: problem }));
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
    expect(files().read('mpmissions/m/expansion/settings/General.json').content).toBe('{"v":2,"upgraded":true}');
    expect(files().text('mpmissions/m/expansion/settings/General.json')).toBe('{"v":2,"upgraded":true}');
    // Other missions only as reference.
    expect(files().text('mpmissions/other/types.xml')).toBe('another mission');
    expect(() => files().write('mpmissions/other/types.xml', 'x')).toThrow();
  });

  it('saves a person\'s edit only over the version it was based on, and creates only what does not exist', () => {
    put('install/mpmissions/m/types.xml', 'v1');
    const { revision } = files().read('mpmissions/m/types.xml');
    // A mod or another person changes the file meanwhile.
    put('install/mpmissions/m/types.xml', 'v2 by a mod');
    expect(() => files().write('mpmissions/m/types.xml', 'mine', revision)).toThrow(expect.objectContaining({ status: 409, details: { stale: true } }));
    expect(text('install/mpmissions/m/types.xml')).toBe('v2 by a mod');

    const current = files().read('mpmissions/m/types.xml').revision;
    const saved = files().write('mpmissions/m/types.xml', 'mine', current);
    expect(files().read('mpmissions/m/types.xml')).toEqual({ content: 'mine', revision: saved });

    expect(() => files().write('mpmissions/m/types.xml', 'new', null)).toThrow('already exists');
    files().write('mpmissions/m/db/new.xml', 'new', null);
    expect(text('install/mpmissions/m/db/new.xml')).toBe('new');
    expect(() => files().write('mpmissions/m/gone.xml', 'x', saved)).toThrow(expect.objectContaining({ status: 409 }));
  });

  it('hides what an interrupted atomic write leaves behind', () => {
    put('install/mpmissions/m/types.xml', 'v1');
    put('install/mpmissions/m/types.xml.0123456789ab.tmp', 'half');
    expect(files().list().map((file) => file.path)).toEqual(['mpmissions/m/types.xml']);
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
    put('install/profiles/Mod/loader.dll', 'native code is never config');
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

    expect(files().read('profiles/real.json').content).toBe('{}');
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
