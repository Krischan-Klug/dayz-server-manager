import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AccountStore } from './accounts.js';
import { LogBus } from './logs.js';
import { tempDir } from './testing.js';

const ACCOUNT = { steamUsername: 'steam-user', steamPassword: 'steam-pass-1', steamApiKey: '', adminPassword: 'admin-pass-1' };

describe('AccountStore', () => {
  it('is set up once the file exists', () => {
    const file = path.join(tempDir(), 'secrets.json');
    const store = new AccountStore(file);
    expect(store.isSetUp).toBe(false);
    expect(store.values.steamUsername).toBe('');

    store.setUp(ACCOUNT);
    expect(store.isSetUp).toBe(true);
    expect(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')))).toEqual(['version', 'steamUsername', 'steamPassword', 'steamApiKey', 'adminPassword']);

    // A new manager reads the same file.
    const reloaded = new AccountStore(file);
    expect(reloaded.values).toMatchObject(ACCOUNT);
    expect(() => reloaded.setUp(ACCOUNT)).toThrow(expect.objectContaining({ status: 409 }));
  });

  it('reads missing fields as empty, and refuses to start on a file it cannot read', () => {
    const file = path.join(tempDir(), 'secrets.json');
    fs.writeFileSync(file, JSON.stringify({ steamUsername: 'steam-user' }));
    expect(new AccountStore(file).values).toEqual({ steamUsername: 'steam-user', steamPassword: '', steamApiKey: '', adminPassword: '' });
    fs.writeFileSync(file, '');
    expect(() => new AccountStore(file)).toThrow(`${file} cannot be read`);
    expect(fs.readFileSync(file, 'utf8')).toBe('');
  });

  it('changes only what it is given and shows secrets as set or not set', () => {
    const store = new AccountStore(path.join(tempDir(), 'secrets.json'));
    expect(() => store.update({ adminPassword: 'x' })).toThrow(expect.objectContaining({ status: 409 }));
    store.setUp(ACCOUNT);

    store.update({ steamApiKey: 'api-key-1', adminPassword: '', steamUsername: undefined });
    expect(store.values).toMatchObject({ steamUsername: 'steam-user', steamApiKey: 'api-key-1', adminPassword: '' });
    expect(store.summary()).toEqual({ steamUsername: 'steam-user', steamPassword: true, steamApiKey: true, adminPassword: false });
  });

  it('feeds the log redaction with the current values', () => {
    const store = new AccountStore(path.join(tempDir(), 'secrets.json'));
    store.setUp(ACCOUNT);
    const log = new LogBus(1500, () => {});
    log.redact(() => store.redactable());

    log.push('steam', 'login steam-user steam-pass-1');
    store.update({ steamPassword: 'steam-pass-2' });
    log.push('steam', 'login steam-user steam-pass-2 steam-pass-1');
    expect(log.retained().map((entry) => entry.text)).toEqual(['login *** ***', 'login *** *** steam-pass-1']);
  });
});
