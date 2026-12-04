import { describe, expect, it } from 'vitest';
import { DEFAULT_CONTENT, DEFAULT_INSTANCE } from '../shared/defaults.js';
import { renderSettings } from '../shared/settings.js';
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

  it('writes the entries as the UI renders them', () => {
    const settings = {
      verifySignatures: 2,
      serverTimeAcceleration: 0.5,
      big: 1e21,
      negative: -3,
      serverTime: 'SystemTime',
      motd: 'Say "hi"; // not a comment',
      empty: '',
      motdList: ['Welcome', 'Rules: "be nice"'],
      none: [],
    };
    const written = renderServerCfg({ instance: DEFAULT_INSTANCE, content: { ...DEFAULT_CONTENT, settings } }, 2305, 'admin');
    for (const line of renderSettings(settings).split('\n')) expect(written).toContain(line);
  });
});
