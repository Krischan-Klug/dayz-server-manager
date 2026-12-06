import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { battlEyeGuid } from '../players/ids.js';
import type { EventData } from '../shared/types.js';
import { OTHER_GUID, PLAYER_GUID, setUp, STEAM_ID } from './testing.js';

describe('players', () => {
  it('kicks and messages only the player the slot still holds', async () => {
    const { call, cookie, rcon, events } = await setUp();
    expect(await call('POST', '/api/players/0/kick', { guid: 'another-guid', reason: 'x' }, cookie)).toMatchObject({ status: 409 });
    expect(await call('POST', '/api/players/1/kick', { guid: PLAYER_GUID }, cookie)).toMatchObject({ status: 409 });
    expect(rcon).toEqual(['players', 'players']);

    expect((await call('POST', '/api/players/0/kick', { guid: PLAYER_GUID, reason: ' Rule 3 ' }, cookie)).status).toBe(200);
    expect(rcon.at(-1)).toBe('kick 0 Rule 3');
    expect(events).toEqual(['kicked: Kicked Survivor: Rule 3 (by boss)']);
    expect((await call('POST', '/api/players/0/kick', { reason: 'x' }, cookie)).status).toBe(400);

    expect((await call('POST', '/api/players/0/message', { guid: PLAYER_GUID, message: 'Hi\nthere' }, cookie)).status).toBe(200);
    expect(rcon.at(-1)).toBe('say 0 Hi there');
    expect((await call('POST', '/api/players/message', { message: 'Welcome to {serverName}' }, cookie)).status).toBe(200);
    expect(rcon.at(-1)).toBe('say -1 Welcome to Test Server');
  });

  it('bans by GUID or Steam64 ID, online players in their slot, and unbans only the entry still listed', async () => {
    const { call, cookie, rcon, events } = await setUp();
    expect((await call('GET', '/api/players/bans', undefined, cookie)).body).toEqual([
      { index: 0, kind: 'guid', id: OTHER_GUID, minutesLeft: null, reason: 'Cheating', name: 'Cheater' },
      { index: 1, kind: 'ip', id: '10.0.0.9', minutesLeft: 120, reason: 'Spam', name: null },
    ]);

    expect((await call('POST', '/api/players/bans', { player: PLAYER_GUID, minutes: 60, reason: 'Spam' }, cookie)).status).toBe(200);
    expect(rcon.slice(-2)).toEqual(['ban 0 60 Spam', 'writeBans']);
    expect((await call('POST', '/api/players/bans', { player: STEAM_ID, minutes: 0, reason: '' }, cookie)).status).toBe(200);
    expect(rcon.slice(-2)).toEqual([`addBan ${battlEyeGuid(STEAM_ID)} 0`, 'writeBans']);
    expect((await call('POST', '/api/players/bans', { player: 'someone', minutes: 0, reason: '' }, cookie)).status).toBe(400);
    expect(events).toEqual([`banned: Banned ${PLAYER_GUID} for 1 hour: Spam (by boss)`, `banned: Banned ${battlEyeGuid(STEAM_ID)} permanently (by boss)`]);

    expect((await call('DELETE', `/api/players/bans/1?id=${OTHER_GUID}`, undefined, cookie)).status).toBe(409);
    expect((await call('DELETE', `/api/players/bans/0?id=${OTHER_GUID}`, undefined, cookie)).status).toBe(200);
    expect(rcon.slice(-2)).toEqual(['removeBan 0', 'writeBans']);
    expect(events.at(-1)).toBe('unbanned: Unbanned Cheater (by boss)');
  });

  it('edits the whitelist, turns it on and edits the priority queue', async () => {
    const { call, cookie, store, server } = await setUp();
    expect((await call('PUT', '/api/players/whitelist', [{ id: STEAM_ID, note: 'Friend' }], cookie)).body).toEqual({
      enabled: false,
      entries: [{ id: expect.stringMatching(/^[\w-]{43}=$/), note: 'Friend', steam64: STEAM_ID }],
    });
    expect((await call('PUT', '/api/players/whitelist', [{ id: 'nope', note: '' }], cookie)).status).toBe(400);
    expect((await call('PUT', '/api/players/whitelist/enabled', { enabled: true }, cookie)).body).toMatchObject({ enabled: true });
    expect(store.load().content.settings.enableWhitelist).toBe(1);
    expect(server.restartNotes).toBe(1);
    expect((await call('PUT', '/api/players/whitelist/enabled', { enabled: true }, cookie)).body).toMatchObject({ enabled: true });
    expect(server.restartNotes).toBe(1);
    expect((await call('PUT', '/api/players/priority', [STEAM_ID, STEAM_ID], cookie)).body).toEqual([STEAM_ID]);
    expect((await call('GET', '/api/players/priority', undefined, cookie)).body).toEqual([STEAM_ID]);
  });

  it('switches the whitelist through its entry however it is spelled, and only in a content.yaml that is valid on disk', async () => {
    const { call, cookie, store, dir } = await setUp();
    store.saveContent({ ...store.load().content, settings: { EnableWhitelist: 1, disableVoN: 0 } });
    expect((await call('GET', '/api/players/whitelist', undefined, cookie)).body).toMatchObject({ enabled: true });
    expect(await call('PUT', '/api/players/whitelist/enabled', { enabled: false }, cookie)).toMatchObject({ status: 200, body: { enabled: false } });
    expect(Object.entries(store.load().content.settings)).toEqual([['EnableWhitelist', 0], ['disableVoN', 0]]);

    // A hand edit that broke the file stays for its author to fix; the last valid version does not replace it.
    const file = path.join(dir, 'content/content.yaml');
    fs.appendFileSync(file, 'mission: "../elsewhere"\n');
    const broken = fs.readFileSync(file, 'utf8');
    expect(await call('PUT', '/api/players/whitelist/enabled', { enabled: true }, cookie)).toMatchObject({
      status: 422,
      body: { error: expect.stringMatching(/^content\.yaml is not valid: /) },
    });
    expect(fs.readFileSync(file, 'utf8')).toBe(broken);
    expect((await call('GET', '/api/players/whitelist', undefined, cookie)).body).toMatchObject({ enabled: false });
  });

  it('never writes the address of an IP ban it removes: not to the history, its file or a listener', async () => {
    const { call, cookie, events, eventLog, rcon, dir, logs } = await setUp();
    const data: EventData[] = [];
    eventLog.subscribe((_event, fields) => data.push(fields));
    expect((await call('DELETE', '/api/players/bans/1?id=10.0.0.9', undefined, cookie)).status).toBe(200);
    expect(rcon.slice(-2)).toEqual(['removeBan 1', 'writeBans']);
    expect(events).toEqual(['unbanned: Unbanned an IP address (by boss)']);
    expect(data).toEqual([{ by: 'boss' }]);
    expect(fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8')).not.toContain('10.0.0.9');
    expect(logs.retained().map((entry) => entry.text).join('\n')).not.toContain('10.0.0.9');
  });

  it('keeps the reason of a ban to one line, for BattlEye and the history alike', async () => {
    const { call, cookie, events, rcon } = await setUp();
    expect((await call('POST', '/api/players/bans', { player: PLAYER_GUID, minutes: 60, reason: 'Spam\nand more' }, cookie)).status).toBe(200);
    expect(rcon.slice(-2)).toEqual(['ban 0 60 Spam and more', 'writeBans']);
    expect(events).toEqual([`banned: Banned ${PLAYER_GUID} for 1 hour: Spam and more (by boss)`]);
  });
});
