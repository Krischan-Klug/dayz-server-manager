import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ECONOMY_CORE as CORE, typesXml } from '../testing.js';
import { setUp } from './testing.js';

describe('economy', () => {
  const TYPES = typesXml('Rifle');

  it('adds, lists and removes economy files, never in place of an existing one', async () => {
    const { call, cookie, dir, store, server, events, signedIn } = await setUp();
    const mission = path.join(dir, 'server/mpmissions', store.load().content.mission);
    fs.mkdirSync(path.join(mission, 'extra'), { recursive: true });
    fs.writeFileSync(path.join(mission, 'cfgeconomycore.xml'), CORE);
    fs.writeFileSync(path.join(mission, 'extra/Cars.xml'), TYPES);
    const { content, revisions } = store.load();
    await call('PUT', '/api/config/content', { revision: revisions.content, content: { ...content, mods: [{ id: '1', name: 'guns', title: 'Guns' }] } }, cookie);
    fs.mkdirSync(path.join(dir, 'workshop/1/Extras'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'workshop/1/Extras/types.xml'), TYPES);
    events.length = 0;
    server.restartNotes = 0;

    const overview = await call('GET', '/api/economy', undefined, cookie);
    expect(overview.body).toEqual({
      mods: [{ id: '1', title: 'Guns', folder: 'mods/guns', files: [], shipped: [{ path: 'Extras/types.xml', type: 'types', entries: 1, replaced: false, unused: false }] }],
      misc: { folder: 'misc', files: [] },
      unsorted: [{ folder: 'extra', files: [expect.objectContaining({ name: 'Cars.xml', entries: 1 })] }],
      vanilla: { references: [], missing: [] },
    });

    // Every change answers with the economy as it is now.
    const shipped = await call('POST', '/api/economy/files', { modId: '1', path: 'Extras/types.xml' }, cookie);
    expect(shipped.body.mods[0]).toMatchObject({ files: [expect.objectContaining({ name: 'types.xml', type: 'types' })], shipped: [] });
    expect((await call('POST', '/api/economy/files', { modId: '1', path: 'Extras/types.xml' }, cookie)).status).toBe(409);
    expect((await call('POST', '/api/economy/files', { modId: null, path: 'Extras/types.xml' }, cookie)).status).toBe(400);
    expect((await call('POST', '/api/economy/files', { modId: '1', name: 'types.xml', content: TYPES }, cookie)).status).toBe(409);
    const added = await call('POST', '/api/economy/files', { modId: null, name: 'Cars.xml', content: TYPES }, cookie);
    expect(added.body.misc).toEqual({ folder: 'misc', files: [expect.objectContaining({ name: 'Cars.xml', type: 'types' })] });
    expect((await call('POST', '/api/economy/files', { folder: 'extra', name: 'Boats.xml', content: TYPES }, cookie)).status).toBe(400);
    expect((await call('POST', '/api/economy/folders/move', { from: 'extra', modId: null }, cookie)).status).toBe(409);
    expect((await call('DELETE', '/api/economy/files?folder=misc&name=Cars.xml', undefined, cookie)).body).toEqual({ ok: true });
    expect((await call('POST', '/api/economy/folders/move', { from: 'extra', modId: null }, cookie)).body).toMatchObject({ unsorted: [], misc: { files: [expect.objectContaining({ name: 'Cars.xml' })] } });
    const moved = await call('POST', '/api/economy/folders/move', { from: 'misc', modId: '1' }, cookie);
    expect(moved.body.mods[0].files.map((file: { name: string }) => file.name)).toEqual(['types.xml', 'Cars.xml']);
    expect(fs.existsSync(path.join(mission, 'mods/guns/Cars.xml'))).toBe(true);
    expect((await call('POST', '/api/economy/vanilla', undefined, cookie)).status).toBe(409);

    expect(events).toEqual(
      [
        'Economy file added from Guns: types.xml',
        'Economy file added: misc/Cars.xml',
        'Economy file removed: misc/Cars.xml',
        'Economy folder extra moved to misc',
        'Economy folder misc moved to mods/guns',
      ].map((text) => `changed: ${text} (by boss)`),
    );
    expect(server.restartNotes).toBe(5);
    expect((await call('GET', '/api/economy', undefined, await signedIn('mona', 'moderator'))).status).toBe(403);
  });

  it('marks a shipped file as not used and as used again without asking for a restart', async () => {
    const { call, cookie, dir, store, server, events, signedIn } = await setUp();
    const mission = path.join(dir, 'server/mpmissions', store.load().content.mission);
    fs.mkdirSync(mission, { recursive: true });
    fs.writeFileSync(path.join(mission, 'cfgeconomycore.xml'), CORE);
    const { content, revisions } = store.load();
    await call('PUT', '/api/config/content', { revision: revisions.content, content: { ...content, mods: [{ id: '1', name: 'guns', title: 'Guns' }] } }, cookie);
    fs.mkdirSync(path.join(dir, 'workshop/1/Extras'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'workshop/1/Extras/types.xml'), TYPES);
    events.length = 0;
    server.restartNotes = 0;

    const marked = await call('POST', '/api/economy/unused', { modId: '1', path: 'Extras/types.xml', unused: true }, cookie);
    expect(marked.body.mods[0].shipped).toEqual([expect.objectContaining({ path: 'Extras/types.xml', unused: true })]);
    expect(store.load().content.mods[0]).toMatchObject({ unusedEconomyFiles: ['Extras/types.xml'] });
    const restored = await call('POST', '/api/economy/unused', { modId: '1', path: 'Extras/types.xml', unused: false }, cookie);
    expect(restored.body.mods[0].shipped).toEqual([expect.objectContaining({ unused: false })]);
    expect(store.load().content.mods[0]).not.toHaveProperty('unusedEconomyFiles');

    expect((await call('POST', '/api/economy/unused', { modId: '9', path: 'Extras/types.xml', unused: true }, cookie)).status).toBe(404);
    expect((await call('POST', '/api/economy/unused', { modId: '1', path: 'Extras/gone.xml', unused: true }, cookie)).status).toBe(404);
    expect((await call('POST', '/api/economy/unused', { modId: '1', path: '../../secrets.json', unused: true }, cookie)).status).toBeGreaterThanOrEqual(400);
    // A hand edit that broke content.yaml is refused, not overwritten.
    const contentFile = path.join(dir, 'content/content.yaml');
    const valid = fs.readFileSync(contentFile, 'utf8');
    fs.writeFileSync(contentFile, `${valid}broken: [`);
    expect((await call('POST', '/api/economy/unused', { modId: '1', path: 'Extras/types.xml', unused: true }, cookie)).status).toBe(422);
    expect(fs.readFileSync(contentFile, 'utf8')).toBe(`${valid}broken: [`);
    fs.writeFileSync(contentFile, valid);
    expect(events).toEqual(['changed: Economy file marked as not used: Guns types.xml (by boss)', 'changed: Economy file used again: Guns types.xml (by boss)']);
    expect(server.restartNotes).toBe(0);
    expect((await call('POST', '/api/economy/unused', { modId: '1', path: 'Extras/types.xml', unused: true }, await signedIn('mona', 'moderator'))).status).toBe(403);
  });

  it('previews an economy file without changing anything, for those who may edit the config', async () => {
    const { call, cookie, dir, store, server, events, signedIn } = await setUp();
    const mission = path.join(dir, 'server/mpmissions', store.load().content.mission);
    fs.mkdirSync(mission, { recursive: true });
    fs.writeFileSync(path.join(mission, 'cfgeconomycore.xml'), CORE);
    const { content, revisions } = store.load();
    await call('PUT', '/api/config/content', { revision: revisions.content, content: { ...content, mods: [{ id: '1', name: 'guns', title: 'Guns' }] } }, cookie);
    fs.mkdirSync(path.join(dir, 'workshop/1'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'workshop/1/cfgeventspawns.xml'), '<eventposdef></eventposdef>');
    events.length = 0;
    server.restartNotes = 0;

    expect((await call('POST', '/api/economy/preview', { modId: '1', path: 'cfgeventspawns.xml' }, cookie)).body).toMatchObject({
      kind: { mergeInto: 'cfgeventspawns.xml' },
      text: '<eventposdef></eventposdef>',
    });
    expect((await call('POST', '/api/economy/preview', { modId: null, name: 'Cars.xml', content: TYPES }, cookie)).body).toMatchObject({
      kind: { type: 'types' },
      entries: 1,
      refusal: null,
    });
    expect((await call('POST', '/api/economy/preview', { modId: null, path: 'cfgeventspawns.xml' }, cookie)).status).toBe(400);
    expect((await call('POST', '/api/economy/preview', { modId: '1', path: '../x.xml' }, cookie)).status).toBe(400);
    expect((await call('POST', '/api/economy/preview', { modId: '1', path: 'missing.xml' }, cookie)).status).toBe(404);

    expect(events).toEqual([]);
    expect(server.restartNotes).toBe(0);
    expect(fs.existsSync(path.join(mission, 'mods'))).toBe(false);
    const mona = await signedIn('mona', 'moderator');
    expect((await call('POST', '/api/economy/preview', { modId: null, name: 'Cars.xml', content: TYPES }, mona)).status).toBe(403);
  });
});
