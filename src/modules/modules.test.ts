// The mod modules over HTTP: the settings files of BaseBuildingPlus and Expansion, the admins of COT.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { liveSetUp, setUp, STEAM_ID } from '../http/testing.js';
import { playerId } from '../players/ids.js';
import { MODULES, type ModuleId } from '../shared/modules.js';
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
      ['/api/modules/bbp/settings/settings', 'BaseBuildingPlus'],
      ['/api/modules/expansion/settings/chat', 'Expansion'],
      ['/api/modules/cot/admins', 'Community Online Tools'],
    ]) {
      expect(await call('GET', url!, undefined, cookie)).toEqual(expect.objectContaining({ status: 409, body: { error: `${title} is not in the mod list` } }));
    }
  });

  it('know only the settings cards the modules declare', async () => {
    const instance = await setUp();
    withMods(instance, 'bbp');
    expect(await instance.call('GET', '/api/modules/bbp/settings/other', undefined, instance.cookie)).toMatchObject({ status: 404 });
    expect(await instance.call('GET', '/api/modules/cf/settings/settings', undefined, instance.cookie)).toMatchObject({ status: 404 });
  });

  it('need the config permission', async () => {
    const instance = await setUp();
    withMods(instance, 'bbp', 'cot');
    const moderator = await instance.signedIn('mona', 'moderator');
    expect((await instance.call('GET', '/api/modules/bbp/settings/settings', undefined, moderator)).status).toBe(403);
    expect((await instance.call('POST', '/api/modules/cot/admins', { steam64: STEAM_ID, roles: ['admin'] }, moderator)).status).toBe(403);
  });
});

describe('mod settings files', () => {
  it('say when the mod has not written its file yet', async () => {
    const instance = await setUp();
    withMods(instance, 'bbp');
    expect(await instance.call('GET', '/api/modules/bbp/settings/settings', undefined, instance.cookie)).toMatchObject({
      status: 409,
      body: { error: 'BaseBuildingPlus has not written BBP_Settings.json yet: start the server once' },
    });
  });

  it('show the declared keys the file has, and change only the saved ones in place while the server is down', async () => {
    const instance = await setUp();
    const { call, cookie, events } = instance;
    const files = serverFiles(instance);
    withMods(instance, 'bbp');
    files.put(BBP_FILE, BBP);
    const url = '/api/modules/bbp/settings/settings';
    const loaded = (await call('GET', url, undefined, cookie)).body as ModSettings;
    const fields = loaded.groups.flatMap((group) => group.fields);
    // Keys the file lacks are left out, so are the mixer positions.
    expect(fields.map((field) => [field.key, field.value])).toEqual([
      ['BBP_BaseBuildAnywhere', 1],
      ['BBP_BuildTime', 1],
      ['BBP_DisableDestroy', 0],
      ['BBP_BuildTools', ['Hammer', 'Hatchet']],
    ]);

    const saved = await call('PUT', url, { revisions: loaded.revisions, values: { BBP_DisableDestroy: 1, BBP_BuildTools: ['Hammer'], BBP_BuildTime: 1 } }, cookie);
    expect(saved.status).toBe(200);
    expect(files.text(BBP_FILE)).toBe(BBP.replace('"BBP_DisableDestroy": 0', '"BBP_DisableDestroy": 1').replace('"Hammer",\n        "Hatchet"', '"Hammer"'));
    expect((saved.body as ModSettings).revisions[BBP_FILE]).not.toBe(loaded.revisions[BBP_FILE]);
    expect(events).toEqual([`changed: BaseBuildingPlus settings saved: ${BBP_FILE} (by boss)`]);
  });

  it('check every value by its kind, and save only over the version loaded', async () => {
    const instance = await setUp();
    const { call, cookie } = instance;
    const files = serverFiles(instance);
    withMods(instance, 'bbp');
    files.put(BBP_FILE, BBP);
    const url = '/api/modules/bbp/settings/settings';
    const { revisions } = (await call('GET', url, undefined, cookie)).body as ModSettings;
    const save = (values: object, base = revisions) => call('PUT', url, { revisions: base, values }, cookie);

    expect(await save({ BBP_DisableDestroy: 2 })).toMatchObject({ status: 400, body: { error: expect.stringMatching(/^No raiding with tools: /) } });
    expect(await save({ BBP_BuildTime: 1.5 })).toMatchObject({ status: 400 });
    expect(await save({ BBP_BuildTime: -1 })).toMatchObject({ status: 400 });
    expect(await save({ BBP_BuildTools: ['Hammer', ''] })).toMatchObject({ status: 400 });
    expect(await save({ BBP_CementMixerLocations: [] })).toMatchObject({ status: 400, body: { error: 'Unknown setting: BBP_CementMixerLocations' } });
    // A declared key the file lacks is not added.
    expect(await save({ BBP_RaidOnlyDoors: 1 })).toMatchObject({ status: 409 });
    expect(files.text(BBP_FILE)).toBe(BBP);

    files.put(BBP_FILE, BBP.replace('"BBP_BuildTime": 1', '"BBP_BuildTime": 2'));
    expect(await save({ BBP_DisableDestroy: 1 })).toMatchObject({ status: 409, body: { stale: true } });
    // Nothing to change: the settings as they are, and no event.
    instance.events.length = 0;
    const fresh = (await call('GET', url, undefined, cookie)).body as ModSettings;
    expect(await save({ BBP_DisableDestroy: 0 }, fresh.revisions)).toMatchObject({ status: 200 });
    expect(instance.events).toEqual([]);
  });

  it('span several files in one card', async () => {
    const instance = await setUp();
    const files = serverFiles(instance);
    withMods(instance, 'expansion');
    files.put('profiles/ExpansionMod/Settings/LogsSettings.json', '{\n    "m_Version": 8,\n    "Chat": 0,\n    "Market": 0\n}');
    files.put('profiles/ExpansionMod/Settings/ChatSettings.json', '{\n    "m_Version": 4,\n    "EnableGlobalChat": 1,\n    "EnablePartyChat": 1,\n    "EnableTransportChat": 1,\n    "EnableExpansionChat": 1,\n    "BlacklistedWords": []\n}');
    const url = '/api/modules/expansion/settings/chat';
    const { revisions } = (await instance.call('GET', url, undefined, instance.cookie)).body as ModSettings;
    expect(await instance.call('PUT', url, { revisions, values: { Chat: 1, EnablePartyChat: 0 } }, instance.cookie)).toMatchObject({ status: 200 });
    expect(files.text('profiles/ExpansionMod/Settings/LogsSettings.json')).toBe('{\n    "m_Version": 8,\n    "Chat": 1,\n    "Market": 0\n}');
    expect(files.text('profiles/ExpansionMod/Settings/ChatSettings.json')).toContain('"EnablePartyChat": 0,\n    "EnableTransportChat": 1');
    expect(instance.events).toHaveLength(2);
  });

  it('stop the running server, write and start it again', async () => {
    const instance = await liveSetUp();
    const { call, cookie, put, text, start, idle, events, dir, runner } = instance;
    withMods(instance, 'bbp');
    // The mod as downloaded, for the start to install it.
    const download = path.join(dir, 'workshop', MODULES.bbp.workshopIds[0], 'addons/basebuildingplus.pbo');
    fs.mkdirSync(path.dirname(download), { recursive: true });
    fs.writeFileSync(download, 'pbo');
    put(BBP_FILE, BBP);
    await start();
    expect(runner.starts).toHaveLength(1);
    const url = '/api/modules/bbp/settings/settings';
    const { revisions } = (await call('GET', url, undefined, cookie)).body as ModSettings;
    expect(await call('PUT', url, { revisions, values: { BBP_DisableDestroy: 1 } }, cookie)).toMatchObject({ status: 202, body: { ok: true } });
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
