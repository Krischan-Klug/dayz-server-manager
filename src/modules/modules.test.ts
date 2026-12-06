// The mod modules over HTTP: the settings of BaseBuildingPlus and Expansion, the admins of COT.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { liveSetUp, setUp, STEAM_ID } from '../http/testing.js';
import { playerId } from '../players/ids.js';
import { MODULES, type ModuleId } from '../shared/modules.js';
import { settingLeaves } from '../shared/modSettings.js';
import type { CotAdmins, ModSettings } from '../shared/types.js';

const BBP_FILE = 'profiles/BaseBuildingPlus/BBP_Settings.json';
/** As BBP writes it: four spaces, a newline at the end */
const BBP = `{
    "BBP_BaseBuildAnywhere": 1,
    "BBP_DisableDestroy": 0,
    "BBP_BuildTime": 1,
    "BBP_BuildTools": [
        "Hammer",
        "Hatchet"
    ],
    "BBP_CementMixerLocations": [
        {
            "position": [
                1200.125,
                3.96,
                3400.875
            ]
        }
    ]
}
`;
const PLAYERS = 'profiles/PermissionsFramework/Players';
const ADMIN_FILE = `{
    "Roles": [
        "admin"
    ],
    "NameRestrictions": {},
    "Stats": {
        "TotalPlaytimeSec": 18545,
        "SessionCount": 19
    }
}`;

type Instance = Awaited<ReturnType<typeof setUp>>;

/** Puts the mods of the modules into the mod list. */
function withMods({ store }: Pick<Instance, 'store'>, ...modules: ModuleId[]) {
  const { content } = store.load();
  store.saveContent({ ...content, mods: modules.map((module) => ({ id: MODULES[module].workshopIds[0], name: module, title: MODULES[module].title })) });
}

/** A file in the server folder of a manager around the stand-in game. */
function serverFiles({ dir }: Pick<Instance, 'dir'>) {
  const at = (file: string) => path.join(dir, 'server', file);
  return {
    put: (file: string, content: string) => {
      fs.mkdirSync(path.dirname(at(file)), { recursive: true });
      fs.writeFileSync(at(file), content);
    },
    text: (file: string) => fs.readFileSync(at(file), 'utf8'),
    exists: (file: string) => fs.existsSync(at(file)),
  };
}

describe('mod modules', () => {
  it('answer 409 while their mod is not in the mod list, and name the mod', async () => {
    const instance = await setUp();
    const { call, cookie } = instance;
    for (const [url, title] of [
      ['/api/modules/bbp/settings', 'BaseBuildingPlus'],
      ['/api/modules/expansion/settings', 'Expansion'],
      ['/api/modules/cot/admins', 'Community Online Tools'],
    ]) {
      expect(await call('GET', url!, undefined, cookie)).toEqual(expect.objectContaining({ status: 409, body: { error: `${title} is not in the mod list` } }));
    }
    expect(await call('PUT', '/api/modules/bbp/settings', { changes: [], revisions: {} }, cookie)).toMatchObject({ status: 409 });
  });

  it('know only the settings the modules declare', async () => {
    const instance = await setUp();
    withMods(instance, 'cot');
    expect(await instance.call('GET', '/api/modules/cot/settings', undefined, instance.cookie)).toMatchObject({ status: 404 });
    expect(await instance.call('GET', '/api/modules/cf/settings', undefined, instance.cookie)).toMatchObject({ status: 404 });
  });

  it('need the config permission', async () => {
    const instance = await setUp();
    withMods(instance, 'bbp', 'cot');
    const moderator = await instance.signedIn('mona', 'moderator');
    expect((await instance.call('GET', '/api/modules/bbp/settings', undefined, moderator)).status).toBe(403);
    expect((await instance.call('PUT', '/api/modules/bbp/settings', { changes: [], revisions: {} }, moderator)).status).toBe(403);
    expect((await instance.call('POST', '/api/modules/cot/admins', { steam64: STEAM_ID, roles: ['admin'] }, moderator)).status).toBe(403);
  });
});

const BBP_URL = '/api/modules/bbp/settings';
const revisionsOf = (settings: ModSettings) => Object.fromEntries(settings.files.map((file) => [file.id, file.revision ?? '']));

describe('mod settings files', () => {
  it('say when the mod has not written its file yet', async () => {
    const instance = await setUp();
    withMods(instance, 'bbp');
    const { status, body } = await instance.call('GET', BBP_URL, undefined, instance.cookie);
    expect(status).toBe(200);
    expect((body as ModSettings).files).toEqual([{ id: 'settings', path: BBP_FILE, state: 'missing' }]);
    // Every page says so.
    expect((body as ModSettings).pages.map((page) => page.sections.length)).toEqual([0, 0, 0, 0]);
  });

  it('show the values the file has, and change only the saved ones in place while the server is down', async () => {
    const instance = await setUp();
    const { call, cookie, events } = instance;
    const files = serverFiles(instance);
    withMods(instance, 'bbp');
    files.put(BBP_FILE, BBP);
    const loaded = (await call('GET', BBP_URL, undefined, cookie)).body as ModSettings;
    // Keys the file lacks are left out.
    expect(settingLeaves(loaded.pages).map((leaf) => leaf.path.join('.'))).toEqual(['BBP_BaseBuildAnywhere', 'BBP_BuildTime', 'BBP_BuildTools', 'BBP_DisableDestroy', 'BBP_CementMixerLocations']);
    expect(loaded.files[0]).toMatchObject({ state: 'ok', data: JSON.parse(BBP) });

    const changes = [
      { file: 'settings', path: ['BBP_DisableDestroy'], value: 1 },
      { file: 'settings', path: ['BBP_BuildTools'], value: ['Hammer'] },
      { file: 'settings', path: ['BBP_BuildTime'], value: 1 },
      { file: 'settings', path: ['BBP_CementMixerLocations'], value: [{ position: [1, 2, 3] }] },
    ];
    const saved = await call('PUT', BBP_URL, { revisions: revisionsOf(loaded), changes }, cookie);
    expect(saved.status).toBe(200);
    expect(files.text(BBP_FILE)).toBe(
      BBP.replace('"BBP_DisableDestroy": 0', '"BBP_DisableDestroy": 1')
        .replace('"Hammer",\n        "Hatchet"', '"Hammer"')
        .replace('1200.125,\n                3.96,\n                3400.875', '1,\n                2,\n                3'),
    );
    expect((saved.body as ModSettings).files[0]!.revision).not.toBe(loaded.files[0]!.revision);
    expect(events).toEqual([`changed: BaseBuildingPlus settings saved: ${BBP_FILE} (by boss)`]);
  });

  it('check every value by its field, and save only over the version loaded', async () => {
    const instance = await setUp();
    const { call, cookie } = instance;
    const files = serverFiles(instance);
    withMods(instance, 'bbp');
    files.put(BBP_FILE, BBP);
    const revisions = revisionsOf((await call('GET', BBP_URL, undefined, cookie)).body as ModSettings);
    const save = (path: string, value: unknown, base = revisions) => call('PUT', BBP_URL, { revisions: base, changes: [{ file: 'settings', path: [path], value }] }, cookie);

    expect(await save('BBP_DisableDestroy', 2)).toMatchObject({ status: 400, body: { error: 'No raiding with tools: 0 or 1' } });
    expect(await save('BBP_BuildTime', 1.5)).toMatchObject({ status: 400 });
    expect(await save('BBP_BuildTime', -1)).toMatchObject({ status: 400 });
    expect(await save('BBP_CementMixerLocations', [{ orientation: [0, 0, 0] }])).toMatchObject({ status: 400, body: { error: 'Public mixers: Row 1: X is missing' } });
    // A declared key the file lacks is not added.
    expect(await save('BBP_RaidOnlyDoors', 1)).toMatchObject({ status: 400, body: { error: 'Unknown setting: BBP_RaidOnlyDoors of settings' } });
    expect(files.text(BBP_FILE)).toBe(BBP);

    files.put(BBP_FILE, BBP.replace('"BBP_BuildTime": 1', '"BBP_BuildTime": 2'));
    expect(await save('BBP_DisableDestroy', 1)).toMatchObject({ status: 409, body: { stale: true, file: 'settings' } });
    // Nothing to change: the settings as they are, and no event.
    instance.events.length = 0;
    const fresh = revisionsOf((await call('GET', BBP_URL, undefined, cookie)).body as ModSettings);
    expect(await save('BBP_DisableDestroy', 0, fresh)).toMatchObject({ status: 200 });
    expect(instance.events).toEqual([]);
  });

  it('save several files of a module at once, in one event', async () => {
    const instance = await setUp();
    const files = serverFiles(instance);
    withMods(instance, 'expansion');
    const logs = 'profiles/ExpansionMod/Settings/LogsSettings.json';
    const chat = 'profiles/ExpansionMod/Settings/ChatSettings.json';
    files.put(logs, '{\n    "m_Version": 8,\n    "Chat": 0,\n    "Market": 0\n}');
    files.put(chat, '{\r\n    "m_Version": 4,\r\n    "EnablePartyChat": 1,\r\n    "ChatColors": {\r\n        "SystemChatColor": "EB45EBFF"\r\n    },\r\n    "BlacklistedWords": []\r\n}');
    const url = '/api/modules/expansion/settings';
    const loaded = (await instance.call('GET', url, undefined, instance.cookie)).body as ModSettings;
    // The logs file shows on its own page, its Chat key on the chat page.
    expect(loaded.pages.map((page) => page.title)).toEqual(expect.arrayContaining(['Chat & notifications', 'Logs']));
    const changes = [
      { file: 'LogsSettings.json', path: ['Chat'], value: 1 },
      { file: 'ChatSettings.json', path: ['EnablePartyChat'], value: 0 },
      { file: 'ChatSettings.json', path: ['ChatColors', 'SystemChatColor'], value: 'FF0000FF' },
      { file: 'ChatSettings.json', path: ['BlacklistedWords'], value: ['bad'] },
    ];
    expect(await instance.call('PUT', url, { revisions: revisionsOf(loaded), changes }, instance.cookie)).toMatchObject({ status: 200 });
    expect(files.text(logs)).toBe('{\n    "m_Version": 8,\n    "Chat": 1,\n    "Market": 0\n}');
    expect(files.text(chat)).toBe(
      '{\r\n    "m_Version": 4,\r\n    "EnablePartyChat": 0,\r\n    "ChatColors": {\r\n        "SystemChatColor": "FF0000FF"\r\n    },\r\n    "BlacklistedWords": [\r\n        "bad"\r\n    ]\r\n}',
    );
    expect(instance.events).toEqual([`changed: Expansion settings saved: ${logs}, ${chat} (by boss)`]);
  });

  it('stop the running server, write and start it again', async () => {
    const instance = await liveSetUp();
    const { call, cookie, put, text, start, idle, events, dir, runner } = instance;
    withMods(instance, 'bbp');
    // The mod as downloaded, for the start to install it.
    const download = path.join(dir, 'workshop', MODULES.bbp.workshopIds[0]!, 'addons/basebuildingplus.pbo');
    fs.mkdirSync(path.dirname(download), { recursive: true });
    fs.writeFileSync(download, 'pbo');
    put(BBP_FILE, BBP);
    await start();
    expect(runner.starts).toHaveLength(1);
    const revisions = revisionsOf((await call('GET', BBP_URL, undefined, cookie)).body as ModSettings);
    const changes = [{ file: 'settings', path: ['BBP_DisableDestroy'], value: 1 }];
    expect(await call('PUT', BBP_URL, { revisions, changes }, cookie)).toMatchObject({ status: 202, body: { ok: true } });
    expect(await idle()).toMatchObject({ state: 'starting', lastError: null });
    expect(text(BBP_FILE)).toBe(BBP.replace('"BBP_DisableDestroy": 0', '"BBP_DisableDestroy": 1'));
    expect(events).toContain(`changed: BaseBuildingPlus settings saved: ${BBP_FILE} (by boss)`);
    // Stopped first, then started again.
    expect(runner.starts).toHaveLength(2);
  });
});

describe('COT admins', () => {
  /** COT's folders with one admin, the placeholder, an ordinary player COT made a file for, and two roles */
  async function cot() {
    const instance = await setUp();
    const files = serverFiles(instance);
    withMods(instance, 'cot');
    files.put(`${PLAYERS}/${STEAM_ID}.json`, ADMIN_FILE);
    files.put(`${PLAYERS}/Your_Steam64_ID.json`, ADMIN_FILE);
    files.put(`${PLAYERS}/${'a'.repeat(43)}.json`, ADMIN_FILE.replace('"admin"', '"everyone"'));
    files.put('profiles/PermissionsFramework/Roles/admin.txt', 'Admin 2\r\n');
    files.put('profiles/PermissionsFramework/Roles/everyone.txt', 'Admin 0\r\n');
    files.put('profiles/PermissionsFramework/Roles/helper.txt', 'Admin 0\r\n');
    const list = async () => (await instance.call('GET', '/api/modules/cot/admins', undefined, instance.cookie)).body as CotAdmins;
    return { ...instance, files, list };
  }

  it('lists the players with a role besides everyone', async () => {
    const { list } = await cot();
    expect(await list()).toEqual({ roles: ['admin', 'helper'], admins: [{ id: STEAM_ID, steam64: STEAM_ID, name: null, roles: ['admin'] }] });
  });

  it('adds an admin in the format COT writes, changes the roles and removes them, keeping the rest of the file', async () => {
    const { call, cookie, files, list, events } = await cot();
    const other = '76561190000000002';
    expect(await call('POST', '/api/modules/cot/admins', { steam64: '123', roles: ['admin'] }, cookie)).toMatchObject({ status: 400 });
    expect(await call('POST', '/api/modules/cot/admins', { steam64: other, roles: ['root'] }, cookie)).toMatchObject({ status: 400, body: { error: 'There is no role root' } });
    expect(await call('POST', '/api/modules/cot/admins', { steam64: STEAM_ID, roles: ['admin'] }, cookie)).toMatchObject({ status: 409 });

    expect(await call('POST', '/api/modules/cot/admins', { steam64: other, roles: ['admin'] }, cookie)).toMatchObject({ status: 200 });
    expect(files.text(`${PLAYERS}/${other}.json`)).toBe(
      '{\n    "Roles": [\n        "admin"\n    ],\n    "NameRestrictions": {},\n    "Stats": {\n        "TotalPlaytimeSec": 0,\n        "SessionCount": 0,\n        "FirstSeenUnix": 0,\n        "LastSeenUnix": 0,\n        "Deaths": 0,\n        "LongestLifeSec": 0,\n        "CurrentLifeStartUnix": 0\n    }\n}',
    );

    expect(await call('PUT', `/api/modules/cot/admins/${STEAM_ID}`, { roles: ['helper', 'admin'] }, cookie)).toMatchObject({ status: 200 });
    expect(files.text(`${PLAYERS}/${STEAM_ID}.json`)).toBe(ADMIN_FILE.replace('"admin"', '"admin",\n        "helper"'));
    expect(await call('DELETE', `/api/modules/cot/admins/${STEAM_ID}`, undefined, cookie)).toMatchObject({ status: 200 });
    expect(files.text(`${PLAYERS}/${STEAM_ID}.json`)).toBe(ADMIN_FILE.replace('"admin"', '"everyone"'));
    expect((await list()).admins.map((admin) => admin.id)).toEqual([other]);
    expect(events).toEqual([
      `changed: Community Online Tools: ${other} added as admin (by boss)`,
      `changed: Community Online Tools: roles of ${STEAM_ID} set to admin, helper (by boss)`,
      `changed: Community Online Tools: ${STEAM_ID} has no role anymore (by boss)`,
    ]);
    expect(await call('PUT', '/api/modules/cot/admins/Your_Steam64_ID', { roles: ['admin'] }, cookie)).toMatchObject({ status: 400 });
    expect(await call('DELETE', '/api/modules/cot/admins/76561190000000009', undefined, cookie)).toMatchObject({ status: 404 });
  });

  it('gives a player the roles in the file COT made for them, by their player ID', async () => {
    const { call, cookie, files } = await cot();
    const other = '76561190000000003';
    const made = playerId(other).replace(/=+$/, '');
    files.put(`${PLAYERS}/${made}.json`, ADMIN_FILE.replace('"admin"', '"everyone"'));
    expect(await call('POST', '/api/modules/cot/admins', { steam64: other, roles: ['admin'] }, cookie)).toMatchObject({ status: 200 });
    expect(files.exists(`${PLAYERS}/${other}.json`)).toBe(false);
    expect(files.text(`${PLAYERS}/${made}.json`)).toBe(ADMIN_FILE.replace('"admin"', '"everyone",\n        "admin"'));
  });
});
