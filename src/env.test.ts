import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadEnv } from './env.js';
import { tempDir } from './testing.js';


describe('loadEnv', () => {
  it('keeps the manager-only secrets apart from the shared data volume', () => {
    const data = tempDir();
    const env = loadEnv({ DATA_DIR: data, SECRETS_DIR: '/secrets' });
    expect([env.accountsFile, env.usersFile, env.sessionKeyFile, env.hooksFile]).toEqual(
      ['secrets.json', 'users.json', 'session-key', 'hooks.json'].map((file) => path.join('/secrets', file)),
    );
    // SteamCMD runs in the manager: the game must not be able to replace it or read its saved login.
    expect([env.steamcmdDir, env.steamHomeDir]).toEqual([path.join('/steam', 'steamcmd'), path.join('/steam', 'home')]);
    // Shared with the runner by design
    expect(fs.readdirSync(data).sort()).toEqual(['rcon-password', 'runner-token']);
  });

  it('refuses a UI_PASSWORD shorter than a user password may be', () => {
    expect(() => loadEnv({ DATA_DIR: tempDir(), UI_PASSWORD: 'short-pw' })).toThrow('UI_PASSWORD must be at least 10 characters');
    expect(loadEnv({ DATA_DIR: tempDir(), UI_PASSWORD: 'long-enough' }).secrets.uiPassword).toBe('long-enough');
    expect(loadEnv({ DATA_DIR: tempDir() }).secrets.uiPassword).toBe('');
  });

  it('refuses an RCon password BattlEye cannot use', () => {
    expect(loadEnv({ DATA_DIR: tempDir(), RCON_PASSWORD: 'x'.repeat(32) }).secrets.rconPassword).toBe('x'.repeat(32));
    expect(() => loadEnv({ DATA_DIR: tempDir(), RCON_PASSWORD: 'x'.repeat(33) })).toThrow('RCON_PASSWORD must be 1 to 32 ASCII characters');
    expect(() => loadEnv({ DATA_DIR: tempDir(), RCON_PASSWORD: 'pässwort' })).toThrow('RCON_PASSWORD');
    expect(() => loadEnv({ DATA_DIR: tempDir(), RCON_PASSWORD: 'two words' })).toThrow('RCON_PASSWORD');
    expect(loadEnv({ DATA_DIR: tempDir() }).secrets.rconPassword).toMatch(/^[0-9a-f]{32}$/);
  });

  it('reads the proxy and cookie settings', () => {
    const base = { DATA_DIR: tempDir() };
    expect(loadEnv(base)).toMatchObject({ trustProxy: false, secureCookies: false, allowPrivateHooks: false });
    expect(loadEnv({ ...base, ALLOW_PRIVATE_HOOKS: 'true' }).allowPrivateHooks).toBe(true);
    expect(loadEnv({ ...base, TRUST_PROXY: '1', COOKIE_SECURE: 'true' })).toMatchObject({ trustProxy: 1, secureCookies: true });
    expect(loadEnv({ ...base, TRUST_PROXY: '10.0.0.0/8' }).trustProxy).toBe('10.0.0.0/8');
  });
});
