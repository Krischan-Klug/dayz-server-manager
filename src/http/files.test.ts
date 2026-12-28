import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { setUp } from './testing.js';

describe('config file syntax on save', () => {
  it('refuses XML and JSON that is not well-formed, unless saved anyway', async () => {
    const { call, cookie, dir } = await setUp();
    const save = (file: string, content: string, force?: boolean) => call('PUT', '/api/files/content', { path: file, content, force, revision: null }, cookie);

    expect(await save('profiles/test.xml', '<types>\n<type name="a">\n</types>')).toMatchObject({
      status: 422,
      body: { error: expect.stringMatching(/^Invalid XML\. Line \d+: /), line: expect.any(Number) },
    });
    expect(fs.existsSync(path.join(dir, 'server/profiles/test.xml'))).toBe(false);
    expect(await save('profiles/test.json', '{"a": }')).toMatchObject({ status: 422, body: { error: expect.stringContaining('Invalid JSON') } });

    expect((await save('profiles/test.xml', '<types>\n<type name="a">\n</types>', true)).status).toBe(200);
    expect(fs.readFileSync(path.join(dir, 'server/profiles/test.xml'), 'utf8')).toContain('<type name="a">');
    expect((await save('profiles/test.json', '{"a": 1}')).status).toBe(200);
    expect((await save('profiles/notes.txt', '<not xml')).status).toBe(200);
  });

  it('saves only over the version the editor loaded', async () => {
    const { call, cookie, dir } = await setUp();
    const file = path.join(dir, 'server/profiles/notes.txt');
    expect((await call('PUT', '/api/files/content', { path: 'profiles/notes.txt', content: 'v1', revision: null }, cookie)).status).toBe(200);
    expect(await call('PUT', '/api/files/content', { path: 'profiles/notes.txt', content: 'again', revision: null }, cookie)).toMatchObject({ status: 409 });
    const loaded = (await call('GET', '/api/files/content?path=profiles/notes.txt', undefined, cookie)).body as { content: string; revision: string };
    expect(loaded.content).toBe('v1');
    fs.writeFileSync(file, 'v2 by a mod');
    expect(await call('PUT', '/api/files/content', { path: 'profiles/notes.txt', content: 'mine', revision: loaded.revision }, cookie)).toMatchObject({
      status: 409,
      body: { stale: true },
    });
    const current = (await call('GET', '/api/files/content?path=profiles/notes.txt', undefined, cookie)).body as { revision: string };
    const saved = await call('PUT', '/api/files/content', { path: 'profiles/notes.txt', content: 'mine', revision: current.revision }, cookie);
    expect(saved).toMatchObject({ status: 200, body: { revision: expect.any(String) } });
    expect(fs.readFileSync(file, 'utf8')).toBe('mine');
  });

  it('deletes a config file once, and nothing outside the config files', async () => {
    const { call, cookie, dir, server, events } = await setUp();
    await call('PUT', '/api/files/content', { path: 'profiles/Mod/notes.txt', content: 'v1', revision: null }, cookie);
    events.length = 0;
    server.restartNotes = 0;

    expect((await call('DELETE', '/api/files?path=profiles/Mod/notes.txt', undefined, cookie)).status).toBe(200);
    // The folder it leaves empty goes with it.
    expect(fs.existsSync(path.join(dir, 'server/profiles/Mod'))).toBe(false);
    expect(await call('DELETE', '/api/files?path=profiles/Mod/notes.txt', undefined, cookie)).toMatchObject({ status: 404, body: { error: 'File not found' } });
    expect((await call('DELETE', '/api/files', undefined, cookie)).status).toBe(400);
    expect((await call('DELETE', '/api/files?path=profiles/../../secrets.json', undefined, cookie)).status).toBeGreaterThanOrEqual(400);
    expect(fs.existsSync(path.join(dir, 'secrets.json'))).toBe(true);
    expect(events).toEqual(['changed: File deleted: profiles/Mod/notes.txt (by boss)']);
    expect(server.restartNotes).toBe(1);
  });

  it('downloads any file of the tree as it is on the server, and nothing outside it', async () => {
    const { call, cookie, dir } = await setUp();
    const bytes = Buffer.from([0, 1, 2, 255, 254]);
    fs.mkdirSync(path.join(dir, 'server/profiles/Mod'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'server/profiles/Mod/data.bin'), bytes);
    await call('PUT', '/api/files/content', { path: 'profiles/Mod/notes.txt', content: 'v1', revision: null }, cookie);

    const binary = await call('GET', '/api/files/download?path=profiles/Mod/data.bin', undefined, cookie);
    expect(binary.status).toBe(200);
    expect(binary.raw.equals(bytes)).toBe(true);
    expect(binary.headers['content-disposition']).toBe('attachment; filename="data.bin"');
    expect((await call('GET', '/api/files/download?path=profiles/Mod/notes.txt', undefined, cookie)).body).toBe('v1');

    // A name a header cannot carry as it is: its UTF-8 form, and a plain stand-in.
    fs.writeFileSync(path.join(dir, 'server/profiles/Mod/Händler € (1).json'), '{}');
    const named = await call('GET', `/api/files/download?path=${encodeURIComponent('profiles/Mod/Händler € (1).json')}`, undefined, cookie);
    expect(named.status).toBe(200);
    expect(named.headers['content-disposition']).toBe(`attachment; filename="H_ndler _ (1).json"; filename*=UTF-8''H%C3%A4ndler%20%E2%82%AC%20%281%29.json`);

    expect((await call('GET', '/api/files/download?path=profiles/Mod/gone.txt', undefined, cookie)).status).toBe(404);
    expect((await call('GET', '/api/files/download?path=profiles/Mod', undefined, cookie)).status).toBe(404);
    expect((await call('GET', '/api/files/download', undefined, cookie)).status).toBe(400);
    expect((await call('GET', '/api/files/download?path=profiles/../../secrets.json', undefined, cookie)).status).toBeGreaterThanOrEqual(400);
    expect((await call('GET', '/api/files/download?path=profiles/Mod/notes.txt')).status).toBe(401);
  });
});
