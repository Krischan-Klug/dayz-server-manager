import { describe, expect, it } from 'vitest';
import { DEFAULT_CONTENT, DEFAULT_INSTANCE } from '../config/defaults.js';
import { renderServerCfg } from '../server/cfg.js';
import { parseSettings, renderSettings, settingValue, withSetting } from './settings.js';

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

describe('serverDZ.cfg entries', () => {
  it('renders them as serverDZ.cfg writes them', () => {
    const text = renderSettings(settings);
    const written = renderServerCfg({ instance: DEFAULT_INSTANCE, content: { ...DEFAULT_CONTENT, settings } }, 2305, 'admin');
    for (const line of text.split('\n')) expect(written).toContain(line);
    expect(text).toContain('motdList[] = {"Welcome", "Rules: ""be nice"""};');
    expect(text).toContain('none[] = {};');
  });

  it('parses exactly what it renders', () => {
    const text = renderSettings(settings);
    expect(parseSettings(text)).toEqual(settings);
    expect(renderSettings(parseSettings(text))).toBe(text);
    expect(parseSettings('')).toEqual({});
  });

  it('tolerates blank lines, spacing and Windows line ends', () => {
    expect(parseSettings('\r\n  a=1 ;\r\n\r\nb[]={ "x" ,"y" };\r\n')).toEqual({ a: 1, b: ['x', 'y'] });
  });

  it('names the line of anything that is not an entry', () => {
    expect(() => parseSettings('a = 1;\nserverTime = SystemTime;')).toThrow('Line 2: not a valid entry');
    expect(() => parseSettings('a = 1')).toThrow('Line 1: not a valid entry');
    expect(() => parseSettings('a = 1; // note')).toThrow('Line 1: not a valid entry');
    expect(() => parseSettings('a = 1e999;')).toThrow('Line 1: not a valid entry');
    expect(() => parseSettings('a[] = {1};')).toThrow('Line 1: not a valid entry');
    expect(() => parseSettings('// note')).toThrow('Line 1: comments are not kept');
    expect(() => parseSettings('a = 1;\nA = 2;')).toThrow('Line 2: A is already set on line 1');
  });

  it('reads and sets single entries in any case, keeping the others in order', () => {
    const entries = { a: 1, logMemory: 60, b: 'x' };
    expect(settingValue(entries, 'LOGMEMORY')).toBe(60);
    expect(settingValue(entries, 'logPlayers')).toBeUndefined();
    expect(Object.entries(withSetting(entries, 'logmemory', 30))).toEqual([['a', 1], ['logMemory', 30], ['b', 'x']]);
    expect(withSetting(entries, 'logMemory', undefined)).toEqual({ a: 1, b: 'x' });
    expect(Object.keys(withSetting(entries, 'logPlayers', 10))).toEqual(['a', 'logMemory', 'b', 'logPlayers']);
    expect(withSetting(entries, 'logPlayers', undefined)).toBe(entries);
  });

  it('refuses entries the manager writes itself', () => {
    expect(() => parseSettings('a = 1;\nhostname = "x";')).toThrow('Line 2: hostname is written by the manager');
    expect(() => parseSettings('MaxPlayers = 10;')).toThrow('MaxPlayers is written by the manager');
    expect(() => parseSettings('class Missions { class DayZ { template = "x"; }; };')).toThrow('Line 1: the mission');
  });
});
