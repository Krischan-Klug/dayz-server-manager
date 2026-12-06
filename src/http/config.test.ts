import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { setUp } from './testing.js';

describe('config saves', () => {
  it('refuses a save based on an outdated revision', async () => {
    const { call, cookie, store, dir } = await setUp();
    const { instance, content, revisions } = store.load();

    expect((await call('PUT', '/api/config/instance', instance, cookie)).status).toBe(400);
    const saved = await call('PUT', '/api/config/instance', { revision: revisions.instance, instance: { ...instance, name: 'First' } }, cookie);
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ instance: { name: 'First' }, revisions: { content: revisions.content } });
    expect((saved.body as { revisions: typeof revisions }).revisions.instance).not.toBe(revisions.instance);

    // A second browser still holds the first revision.
    const stale = await call('PUT', '/api/config/instance', { revision: revisions.instance, instance: { ...instance, name: 'Second' } }, cookie);
    expect(stale).toMatchObject({ status: 409, body: { stale: true } });
    expect(store.load().instance.name).toBe('First');

    // An edit on disk counts as well.
    fs.appendFileSync(path.join(dir, 'content/content.yaml'), '# edited by hand\n');
    expect((await call('PUT', '/api/config/content', { revision: revisions.content, content }, cookie)).status).toBe(409);
    expect((await call('PUT', '/api/config/content', { revision: store.load().revisions.content, content }, cookie)).status).toBe(200);
  });

  it('names a file broken on disk to the config page, while the rest of the manager goes on with its last valid version', async () => {
    const { call, cookie, store, dir } = await setUp();
    const { instance, revisions } = store.load();
    // Broken YAML: a key given twice.
    fs.appendFileSync(path.join(dir, 'instance.yaml'), 'maxPlayers: 1000\n');
    expect(store.load().instance).toEqual(instance);
    expect(await call('GET', '/api/config', undefined, cookie)).toMatchObject({
      status: 422,
      body: { error: expect.stringMatching(/^instance\.yaml is not valid: Map keys must be unique/) },
    });
    // A save based on the version the page showed before is stale; reloading shows the problem above.
    expect(await call('PUT', '/api/config/instance', { revision: revisions.instance, instance }, cookie)).toMatchObject({ status: 409, body: { stale: true } });
  });
});
