import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { Packages } from '../packages.js';
import { renderServerCfg } from '../server/cfg.js';
import { ConfigFiles } from './files.js';
import { DEFAULT_CONTENT, DEFAULT_INSTANCE } from './schema.js';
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
    expect(store().load()).toEqual({ instance: DEFAULT_INSTANCE, content: DEFAULT_CONTENT });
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
  const files = () => new ConfigFiles(at('content/files'), at('install'), at('applied.json'), () => 'm');
  const exists = (file: string) => fs.existsSync(at(file));

  it('shows the current mission as the union of content and installation, the content winning', () => {
    put('content/files/mpmissions/m/ours.xml', 'content only');
    put('install/mpmissions/m/stock.xml', 'installation only');
    put('content/files/mpmissions/m/both.xml', 'ours');
    put('install/mpmissions/m/both.xml', 'installed, longer');
    put('install/mpmissions/other/types.xml', 'another mission');
    put('install/serverDZ.cfg', 'outside');
    expect(files().list()).toEqual([
      { path: 'mpmissions/m/both.xml', size: 4, editable: true },
      { path: 'mpmissions/m/ours.xml', size: 12, editable: true },
      { path: 'mpmissions/m/stock.xml', size: 17, editable: true },
    ]);
    expect(files().read('mpmissions/m/both.xml')).toBe('ours');
    expect(files().read('mpmissions/m/stock.xml')).toBe('installation only');

    // Saving takes a file over into the content; the installation stays as it is until apply.
    files().write('mpmissions/m/stock.xml', 'edited');
    expect(text('content/files/mpmissions/m/stock.xml')).toBe('edited');
    expect(text('install/mpmissions/m/stock.xml')).toBe('installation only');
  });

  it('reads, writes and deletes profiles/ files on the server, without a copy in the content', () => {
    put('install/profiles/PermissionsFramework/roles.json', '{}');
    expect(files().list().map((file) => file.path)).toEqual(['profiles/PermissionsFramework/roles.json']);
    files().write('profiles/PermissionsFramework/roles.json', '{"admin":1}');
    files().write('profiles/New/config.json', '{}');
    expect(text('install/profiles/PermissionsFramework/roles.json')).toBe('{"admin":1}');
    expect(exists('install/profiles/New/config.json')).toBe(true);
    expect(exists('content/files/profiles')).toBe(false);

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

  it('deletes a mission file from the content and the installation', () => {
    put('content/files/mpmissions/m/both.xml', 'ours');
    put('install/mpmissions/m/both.xml', 'installed');
    put('install/mpmissions/m/stock.xml', 'installed');
    files().remove('mpmissions/m/both.xml');
    files().remove('mpmissions/m/stock.xml');
    expect(files().list()).toEqual([]);
    expect(() => files().remove('mpmissions/m/both.xml')).toThrow('not found');
  });

  it('applies the mission files, removes what left the content and leaves profiles/ alone', () => {
    put('content/files/mpmissions/m/types.xml', 'v1');
    put('content/files/profiles/stray.json', 'not applied');
    put('install/profiles/admin.json', 'changed in game');
    files().apply();
    files().write('mpmissions/m/types.xml', 'v2');
    expect(files().apply()).toEqual({ copied: 1, removed: 0 });
    expect(text('install/mpmissions/m/types.xml')).toBe('v2');
    expect(text('install/profiles/admin.json')).toBe('changed in game');
    expect(exists('install/profiles/stray.json')).toBe(false);

    fs.rmSync(at('content/files/mpmissions/m/types.xml'));
    expect(files().apply()).toEqual({ copied: 0, removed: 1 });
    expect(exists('install/mpmissions/m/types.xml')).toBe(false);
  });

  it('lists the mission folders of content and installation', () => {
    expect(files().missions()).toEqual([]);
    put('content/files/mpmissions/empty.sahrani/init.c', '');
    put('install/mpmissions/dayzOffline.enoch/init.c', '');
    put('install/mpmissions/empty.sahrani/init.c', '');
    put('install/mpmissions/readme.txt', '');
    expect(files().missions()).toEqual(['dayzOffline.enoch', 'empty.sahrani']);
  });
});

describe('Packages', () => {
  const store = () => new ConfigStore(at('instance.yaml'), at('content/content.yaml'));
  const files = () => new ConfigFiles(at('content/files'), at('install'), at('applied.json'), () => store().load().content.mission);
  const packages = () => new Packages(at('content'), files(), at('packages'), at('staging'));
  const mission = 'content/files/mpmissions/m';

  it('carries the configuration to another state: stage shows the difference, apply takes it over and keeps history', async () => {
    // A hand-written, partial content.yaml is valid: missing keys come from the defaults.
    put('content/content.yaml', 'mission: m');
    put(`${mission}/a.xml`, 'same');
    put(`${mission}/b.xml`, 'old');
    put(`${mission}/c.xml`, 'only in package');
    put('install/profiles/Mod/roles.json', 'v1');
    put('install/profiles/Mod/kept.json', 'kept');
    put('install/profiles/server.log', 'not exported');
    const exported = await packages().create('export');

    // The "other instance": different settings and files.
    store().saveContent({ ...DEFAULT_CONTENT, mission: 'm', mods: [{ id: '1', name: 'x' }] });
    put(`${mission}/b.xml`, 'new');
    fs.rmSync(at(`${mission}/c.xml`));
    put(`${mission}/d.xml`, 'only here');
    put('install/profiles/Mod/roles.json', 'v2');
    fs.rmSync(at('install/profiles/Mod/kept.json'));
    put('install/profiles/Mod/created-here.json', 'stays');
    fs.rmSync(at('install/profiles/server.log'));

    const diff = await packages().stage(packages().archives.fileOf(exported.name));
    expect(diff).toEqual({
      added: ['mpmissions/m/c.xml', 'profiles/Mod/kept.json'],
      changed: ['mpmissions/m/b.xml', 'profiles/Mod/roles.json'],
      removed: ['mpmissions/m/d.xml'],
      settingsChanged: true,
    });

    await packages().apply();
    expect(text(`${mission}/b.xml`)).toBe('old');
    expect(fs.existsSync(at(`${mission}/d.xml`))).toBe(false);
    expect(text('install/profiles/Mod/roles.json')).toBe('v1');
    expect(text('install/profiles/Mod/kept.json')).toBe('kept');
    expect(text('install/profiles/Mod/created-here.json')).toBe('stays');
    expect(fs.existsSync(at('install/profiles/server.log'))).toBe(false);
    expect(fs.existsSync(at('content/files/profiles'))).toBe(false);
    expect(store().load().content.mods).toEqual([]);
    expect(packages().staged()).toBeNull();
    expect(packages().archives.list().some((archive) => archive.name.includes('before-import'))).toBe(true);
  });

  it('rejects archives that are not a config package', async () => {
    store().load();
    await expect(packages().stageUpload(Buffer.from('not an archive'))).rejects.toThrow('not a valid config package');
    expect(packages().staged()).toBeNull();
  });
});
