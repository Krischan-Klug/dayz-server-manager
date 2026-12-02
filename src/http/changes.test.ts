import { describe, expect, it } from 'vitest';
import { DEFAULT_CONTENT, DEFAULT_INSTANCE } from '../config/defaults.js';
import type { ModRef } from '../shared/types.js';
import { contentChange, counted, instanceChange, names, rconText } from './changes.js';

const CF: ModRef = { id: '1559212036', name: 'cf', title: 'CF' };
const DABS: ModRef = { id: '2545327648', name: 'dabs', title: 'Dabs Framework' };
const TOOLS: ModRef = { id: '1564026768', name: 'cot' };

describe('change sentences', () => {
  it('names the instance settings that changed, never their values', () => {
    const before = DEFAULT_INSTANCE;
    expect(instanceChange(before, { ...before })).toBeNull();
    const after = { ...before, password: 'join-secret', restart: { ...before.restart, times: ['06:00'] } };
    expect(instanceChange(before, after)).toBe('Server settings changed: join password, restarts');
  });

  it('names the mods added and removed, the mission and other content changes', () => {
    const before = { ...DEFAULT_CONTENT, mods: [CF, TOOLS] };
    expect(contentChange(before, { ...before })).toBeNull();
    expect(contentChange(before, { ...before, mods: [CF, DABS] })).toBe('Mods added: Dabs Framework; mods removed: cot');
    expect(contentChange(before, { ...before, mods: [TOOLS, CF] })).toBe('Mod order changed');
    expect(contentChange(before, { ...before, mods: [CF, { ...TOOLS, title: 'Community Online Tools' }] })).toBe('Mod details changed');
    expect(contentChange(before, { ...before, serverMods: [DABS], mission: 'x.sahrani', settings: { hostname: 'secret' } })).toBe(
      'Server mods added: Dabs Framework; mission set to x.sahrani; game settings changed',
    );
  });

  it('shortens long lists and counts entries by ID', () => {
    expect(names(['a', 'b', 'c', 'd', 'e', 'f', 'g'])).toBe('a, b, c, d, e and 2 more');
    expect(counted(['1', '2'], ['2', '3', '4'])).toBe(': 2 added, 1 removed');
    expect(counted(['1'], ['1'])).toBe('');
  });

  it('keeps an RCon command on one line and short, without the arguments of a login or password', () => {
    expect(rconText('players')).toBe('RCon command: players');
    expect(rconText('say -1  Hello\nthere')).toBe('RCon command: say -1 Hello there');
    expect(rconText(`say -1 ${'x'.repeat(200)}`)).toHaveLength('RCon command: '.length + 100);
    expect(rconText('#login admin-pass-1')).toBe('RCon command: #login (arguments hidden)');
    expect(rconText('RConPassword new-pass-1')).toBe('RCon command: RConPassword (arguments hidden)');
    expect(rconText('#exec password=abc')).toBe('RCon command: #exec (arguments hidden)');
    expect(rconText('#login')).toBe('RCon command: #login');
    expect(rconText('addBan 203.0.113.7 60 cheating')).toBe('RCon command: addBan <address> 60 cheating');
  });
});
