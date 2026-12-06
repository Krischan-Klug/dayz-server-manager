import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ModRef } from '../shared/types.js';
import { setUp } from './testing.js';

const ID = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde=';
const RUN = 'DayZServer_2026-12-05_13-53-42.ADM';
const EXPANSION: ModRef = { id: '2572331007', name: 'dayz-expansion-bundle' };

describe('chat', () => {
  it('lists the runs, reads the chat of one and downloads it, Expansion channels only while Expansion is in the mod list', async () => {
    const { call, cookie, dir, store, signedIn } = await setUp();
    const profiles = path.join(dir, 'server/profiles');
    fs.mkdirSync(profiles, { recursive: true });
    fs.writeFileSync(path.join(profiles, 'DayZServer_x64.RPT'), 'server log\n');
    fs.writeFileSync(
      path.join(profiles, RUN),
      [
        '',
        'AdminLog started on 2026-12-05 at 13:53:42',
        `13:54:00 | Chat("Ann"(id=${ID})): hello`,
        `13:54:01 | [Chat - Global]("Bob"(id=${ID})): hi all`,
        '',
      ].join('\n'),
    );

    expect((await call('GET', '/api/players/chat', undefined, cookie)).body).toEqual([{ name: RUN, started: '2026-12-05T13:53:42', current: false }]);
    expect((await call('GET', `/api/players/chat/${RUN}`, undefined, cookie)).body).toEqual({
      messages: [{ at: '2026-12-05T13:54:00', name: 'Ann', text: 'hello' }],
      truncated: false,
    });

    const { content, revisions } = store.loadExact();
    store.saveContent({ ...content, mods: [...content.mods, EXPANSION] }, revisions.content);
    const moderator = await signedIn('mona', 'moderator');
    expect((await call('GET', `/api/players/chat/${RUN}`, undefined, moderator)).body).toMatchObject({
      messages: [{ name: 'Ann' }, { at: '2026-12-05T13:54:01', channel: 'Global', module: 'expansion', name: 'Bob', text: 'hi all' }],
    });

    const file = await call('GET', `/api/players/chat/${RUN}/download`, undefined, cookie);
    expect(file).toMatchObject({ status: 200, body: '--- 2026-12-05 ---\n13:54:00 Ann: hello\n13:54:01 [Global] Bob: hi all\n' });
    expect(file.headers['content-type']).toContain('text/plain');
    expect(file.headers['content-disposition']).toBe('attachment; filename="DayZServer_2026-12-05_13-53-42-chat.txt"');
    expect(String(file.body)).not.toContain(ID);
  });

  it('takes only listed admin logs by name, and only with the players permission', async () => {
    const { call, cookie } = await setUp();
    expect((await call('GET', '/api/players/chat/DayZServer_x64.RPT', undefined, cookie)).status).toBe(400);
    expect((await call('GET', '/api/players/chat/..%2Fsecret.ADM', undefined, cookie)).status).toBe(400);
    expect((await call('GET', '/api/players/chat/missing.ADM', undefined, cookie)).status).toBe(404);
    expect((await call('GET', '/api/players/chat/missing.ADM/download', undefined, cookie)).status).toBe(404);
    expect((await call('GET', '/api/players/chat', undefined, cookie)).body).toEqual([]);
    for (const url of ['/api/players/chat', '/api/players/chat/x.ADM', '/api/players/chat/x.ADM/download']) {
      expect((await call('GET', url)).status).toBe(401);
    }
  });
});
