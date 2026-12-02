import { describe, expect, it } from 'vitest';
import { DEFAULT_CONTENT, DEFAULT_INSTANCE } from '../config/defaults.js';
import { renderServerCfg } from './cfg.js';

describe('renderServerCfg', () => {
  it('writes settings, managed values and the mission', () => {
    const cfg = renderServerCfg(
      {
        instance: { ...DEFAULT_INSTANCE, name: 'My "best" server', password: 'join' },
        content: { ...DEFAULT_CONTENT, settings: { disableVoN: 0, motd: ['a', 'b'], hostname: 'ignored' } },
      },
      2305,
      'secret',
    );
    expect(cfg).toContain('hostname = "My ""best"" server";');
    expect(cfg).toContain('password = "join";');
    expect(cfg).toContain('passwordAdmin = "secret";');
    expect(cfg).toContain('steamQueryPort = 2305;');
    expect(cfg).toContain('disableVoN = 0;');
    expect(cfg).toContain('motd[] = {"a", "b"};');
    expect(cfg).toContain('template = "dayzOffline.chernarusplus";');
    expect(cfg).not.toContain('ignored');
  });
});
