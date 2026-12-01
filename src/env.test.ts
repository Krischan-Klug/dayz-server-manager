import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadEnv } from './env.js';

const dataDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dzm-'));

describe('loadEnv', () => {
  it('keeps the manager-only secrets apart from the shared data volume', () => {
    const data = dataDir();
    const env = loadEnv({ DATA_DIR: data, SECRETS_DIR: '/secrets' });
    expect([env.secretsFile, env.usersFile, env.sessionKeyFile, env.hooksFile]).toEqual(
      ['secrets.json', 'users.json', 'session-key', 'hooks.json'].map((file) => path.join('/secrets', file)),
    );
    // Shared with the runner by design
    expect(fs.readdirSync(data).sort()).toEqual(['rcon-password', 'runner-token']);
  });

  it('refuses an RCon password BattlEye cannot use', () => {
    expect(loadEnv({ DATA_DIR: dataDir(), RCON_PASSWORD: 'x'.repeat(32) }).secrets.rconPassword).toBe('x'.repeat(32));
    expect(() => loadEnv({ DATA_DIR: dataDir(), RCON_PASSWORD: 'x'.repeat(33) })).toThrow('RCON_PASSWORD must be 1 to 32 ASCII characters');
    expect(() => loadEnv({ DATA_DIR: dataDir(), RCON_PASSWORD: 'pässwort' })).toThrow('RCON_PASSWORD');
    expect(() => loadEnv({ DATA_DIR: dataDir(), RCON_PASSWORD: 'two words' })).toThrow('RCON_PASSWORD');
    expect(loadEnv({ DATA_DIR: dataDir() }).secrets.rconPassword).toMatch(/^[0-9a-f]{32}$/);
  });

  it('reads the proxy and cookie settings', () => {
    const base = { DATA_DIR: dataDir() };
    expect(loadEnv(base)).toMatchObject({ trustProxy: false, secureCookies: false });
    expect(loadEnv({ ...base, TRUST_PROXY: '1', COOKIE_SECURE: 'true' })).toMatchObject({ trustProxy: 1, secureCookies: true });
    expect(loadEnv({ ...base, TRUST_PROXY: '10.0.0.0/8' }).trustProxy).toBe('10.0.0.0/8');
  });
});
