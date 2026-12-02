import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LogBus } from './logs.js';
import { hashPassword, SecretStore, verifyPassword, writeSecretFile } from './secrets.js';
import { tempDir } from './testing.js';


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
    const dir = tempDir();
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
  it('is set up once the file exists', () => {
    const file = path.join(tempDir(), 'secrets.json');
    const store = new SecretStore(file);
    expect(store.isSetUp).toBe(false);
    expect(store.values.steamUsername).toBe('');

    store.setUp(ACCOUNT);
    expect(store.isSetUp).toBe(true);
    expect(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')))).toEqual(['steamUsername', 'steamPassword', 'steamApiKey', 'adminPassword']);

    // A new manager reads the same file.
    const reloaded = new SecretStore(file);
    expect(reloaded.values).toMatchObject(ACCOUNT);
    expect(() => reloaded.setUp(ACCOUNT)).toThrow(expect.objectContaining({ status: 409 }));
  });

  it('changes only what it is given and shows secrets as set or not set', () => {
    const store = new SecretStore(path.join(tempDir(), 'secrets.json'));
    expect(() => store.update({ adminPassword: 'x' })).toThrow(expect.objectContaining({ status: 409 }));
    store.setUp(ACCOUNT);

    store.update({ steamApiKey: 'api-key-1', adminPassword: '', steamUsername: undefined });
    expect(store.values).toMatchObject({ steamUsername: 'steam-user', steamApiKey: 'api-key-1', adminPassword: '' });
    expect(store.summary()).toEqual({ steamUsername: 'steam-user', steamPassword: true, steamApiKey: true, adminPassword: false });
  });

  it('feeds the log redaction with the current values', () => {
    const store = new SecretStore(path.join(tempDir(), 'secrets.json'));
    store.setUp(ACCOUNT);
    const log = new LogBus(1500, () => {});
    log.redact(() => store.redactable());

    log.push('steam', 'login steam-user steam-pass-1');
    store.update({ steamPassword: 'steam-pass-2' });
    log.push('steam', 'login steam-user steam-pass-2 steam-pass-1');
    expect(log.history().map((entry) => entry.text)).toEqual(['login *** ***', 'login *** *** steam-pass-1']);
  });
});
