import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LogBus } from './logs.js';
import { hashPassword, SecretStore, verifyPassword, writeSecretFile } from './secrets.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dzm-'));

const ACCOUNT = { steamUsername: 'steam-user', steamPassword: 'steam-pass-1', steamApiKey: '', adminPassword: 'admin-pass-1' };

describe('passwords', () => {
  it('hashes with a random salt and verifies', async () => {
    const first = await hashPassword('ui-pass-123');
    const second = await hashPassword('ui-pass-123');
    expect(first).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    expect(first).not.toBe(second);
    expect(await verifyPassword('ui-pass-123', first)).toBe(true);
    expect(await verifyPassword('ui-pass-124', first)).toBe(false);
    expect(await verifyPassword('ui-pass-123', 'garbage')).toBe(false);
  });
});

describe('writeSecretFile', () => {
  it('replaces the file in one step, readable by its owner only', () => {
    const dir = tmp();
    const file = path.join(dir, 'nested', 'secret');
    writeSecretFile(file, 'one');
    writeSecretFile(file, 'two');
    expect(fs.readFileSync(file, 'utf8')).toBe('two');
    expect(fs.readdirSync(path.dirname(file))).toEqual(['secret']);
    // Windows has no Unix modes.
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });
});

describe('SecretStore', () => {
  it('is set up once the file exists and keeps the UI password only as a hash', async () => {
    const file = path.join(tmp(), 'secrets.json');
    const store = new SecretStore(file);
    expect(store.isSetUp).toBe(false);
    expect(store.values.steamUsername).toBe('');
    expect(await store.checkUiPassword('')).toBe(false);

    await store.setUp(ACCOUNT, 'ui-pass-123');
    expect(store.isSetUp).toBe(true);
    const stored = fs.readFileSync(file, 'utf8');
    expect(stored).not.toContain('ui-pass-123');
    expect(Object.keys(JSON.parse(stored))).toEqual(['steamUsername', 'steamPassword', 'steamApiKey', 'adminPassword', 'uiPasswordHash']);

    // A new manager reads the same file.
    const reloaded = new SecretStore(file);
    expect(reloaded.values).toMatchObject(ACCOUNT);
    expect(await reloaded.checkUiPassword('ui-pass-123')).toBe(true);
    expect(await reloaded.checkUiPassword('wrong-pass')).toBe(false);
    await expect(reloaded.setUp(ACCOUNT, 'ui-pass-123')).rejects.toMatchObject({ status: 409 });
  });

  it('requires a UI password unless UI_PASSWORD is set, and keeps a hash of that one', async () => {
    await expect(new SecretStore(path.join(tmp(), 'secrets.json')).setUp(ACCOUNT)).rejects.toMatchObject({ status: 400 });

    const file = path.join(tmp(), 'secrets.json');
    const store = new SecretStore(file, 'env-pass-123');
    await store.setUp(ACCOUNT, 'ignored-pass');
    expect(await store.checkUiPassword('env-pass-123')).toBe(true);
    expect(await store.checkUiPassword('ignored-pass')).toBe(false);
    await expect(store.update({}, 'new-pass-123')).rejects.toMatchObject({ status: 409 });
    // Without UI_PASSWORD the stored hash of it still works.
    expect(await new SecretStore(file).checkUiPassword('env-pass-123')).toBe(true);
  });

  it('changes only what it is given and shows secrets as set or not set', async () => {
    const store = new SecretStore(path.join(tmp(), 'secrets.json'));
    await expect(store.update({ adminPassword: 'x' })).rejects.toMatchObject({ status: 409 });
    await store.setUp(ACCOUNT, 'ui-pass-123');

    await store.update({ steamApiKey: 'api-key-1', adminPassword: '', steamUsername: undefined });
    expect(store.values).toMatchObject({ steamUsername: 'steam-user', steamApiKey: 'api-key-1', adminPassword: '' });
    expect(store.summary()).toEqual({ steamUsername: 'steam-user', steamPassword: true, steamApiKey: true, adminPassword: false, uiPasswordFromEnv: false });

    await store.update({}, 'ui-pass-456');
    expect(await store.checkUiPassword('ui-pass-456')).toBe(true);
    expect(await store.checkUiPassword('ui-pass-123')).toBe(false);
  });

  it('feeds the log redaction with the current values', async () => {
    const store = new SecretStore(path.join(tmp(), 'secrets.json'));
    await store.setUp(ACCOUNT, 'ui-pass-123');
    const log = new LogBus();
    log.redact(() => store.redactable());

    log.push('steam', 'login steam-user steam-pass-1');
    await store.update({ steamPassword: 'steam-pass-2' });
    log.push('steam', 'login steam-user steam-pass-2 steam-pass-1');
    expect(log.history().map((entry) => entry.text)).toEqual(['login *** ***', 'login *** *** steam-pass-1']);
  });
});
