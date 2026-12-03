import { describe, expect, it } from 'vitest';
import { parseSteamLine, steamProgress } from './progress.js';

const MB = 1024 * 1024;

describe('parseSteamLine', () => {
  // Lines as SteamCMD printed them, without the colour codes `runProcess` removes.
  it('reads how far SteamCMD is with updating itself', () => {
    expect(parseSteamLine('[  5%] Downloading update (5491 of 41429 KB)...')).toEqual({
      kind: 'self-update',
      percent: 5,
      bytes: { done: 5491 * 1024, total: 41429 * 1024 },
    });
    expect(parseSteamLine('[----] Downloading update (0 of 41429 KB)...')).toBeNull();
    for (const line of [
      '[100%] Download Complete.',
      '[100%] Download complete.',
      '[----] Applying update...',
      '[----] Extracting package...',
      '[----] Installing update...',
      '[----] Cleaning up...',
    ]) {
      expect(parseSteamLine(line)).toEqual({ kind: 'self-update' });
    }
  });

  it('takes the line before the login for its beginning', () => {
    expect(parseSteamLine('Loading Steam API...OK')).toEqual({ kind: 'login' });
    expect(parseSteamLine('Loading Steam API...CCompatManager::UpdateInvalidPlatformTracking: ignoring k_nAppIdAll, use YldRebuildInvalidPlatformTracking instead')).toEqual({
      kind: 'login',
    });
  });

  it('reads the states of the game download with percentage and bytes', () => {
    expect(parseSteamLine(' Update state (0x61) downloading, progress: 44.98 (50053600 / 111284048)')).toEqual({
      kind: 'game',
      phase: 'downloading',
      percent: 44.98,
      bytes: { done: 50053600, total: 111284048 },
    });
    expect(parseSteamLine(' Update state (0x81) verifying update, progress: 38.88 (377126211 / 970035750)')).toEqual({
      kind: 'game',
      phase: 'verifying update',
      percent: 38.88,
      bytes: { done: 377126211, total: 970035750 },
    });
    // Nothing to measure against yet: no numbers.
    expect(parseSteamLine(' Update state (0x3) reconfiguring, progress: 0.00 (0 / 0)')).toEqual({ kind: 'game', phase: 'reconfiguring' });
    expect(parseSteamLine(' Update state (0x0) unknown, progress: 0.00 (0 / 0)')).toBeNull();
  });

  it('reads the start and the end of a Workshop item, also with the next command on the same line', () => {
    expect(parseSteamLine('Downloading item 1559212036 ...')).toEqual({ kind: 'mod', id: '1559212036' });
    expect(
      parseSteamLine(
        'Success. Downloaded item 1559212036 to "/data/server/steamapps/workshop/content/221100/1559212036" (538560 bytes) workshop_download_item 221100 2545327648',
      ),
    ).toEqual({ kind: 'mod-done', id: '1559212036' });
  });

  it('says nothing about every other line', () => {
    for (const line of [
      '',
      "Redirecting stderr to '/home/node/Steam/logs/stderr.txt'",
      '[  0%] Checking for available updates...',
      '[----] Verifying installation...',
      '[----] Update complete, launching Steamcmd...',
      'Steam Console Client (c) Valve Corporation - version 1794537082',
      "Logging in user 'someone' [U:1:1234567] to Steam Public...OK",
      'Connecting anonymously to Steam Public...OK',
      'Waiting for client config...OK',
      'Waiting for user info...OK',
      "Success! App '223350' fully installed.",
      'Unloading Steam API...OK',
    ]) {
      expect(parseSteamLine(line)).toBeNull();
    }
  });
});

describe('steamProgress', () => {
  it('names the steps of a login check', () => {
    const describe = steamProgress();
    expect(describe({ kind: 'install' })).toEqual({ step: 'Downloading SteamCMD' });
    expect(describe({ kind: 'self-update', percent: 36, bytes: { done: 18 * MB, total: 41 * MB } })).toEqual({
      step: 'Updating SteamCMD',
      percent: 36,
      bytes: { done: 18 * MB, total: 41 * MB },
    });
    expect(describe({ kind: 'self-update' })).toEqual({ step: 'Updating SteamCMD' });
    expect(describe({ kind: 'login' })).toEqual({ step: 'Signing in to Steam' });
  });

  it('names the states of the game download', () => {
    const describe = steamProgress();
    expect(describe({ kind: 'game', phase: 'downloading', percent: 45, bytes: { done: 45, total: 100 } })).toEqual({
      step: 'Downloading the game',
      percent: 45,
      bytes: { done: 45, total: 100 },
    });
    expect(describe({ kind: 'game', phase: 'verifying update', percent: 10 })).toMatchObject({ step: 'Verifying the game', percent: 10 });
    expect(describe({ kind: 'game', phase: 'reconfiguring' })).toEqual({ step: 'Game update: reconfiguring' });
  });

  it('counts the mods of a run by title, and goes on counting when a later attempt starts over with the rest', () => {
    const describe = steamProgress([
      { id: '10', title: 'CF' },
      { id: '20', title: 'DayZ-Expansion-Bundle' },
      { id: '30', title: 'Sahrani' },
    ]);
    expect(describe({ kind: 'mod', id: '10' })).toEqual({ step: 'Mod 1 of 3: CF', series: { index: 1, count: 3 } });
    expect(describe({ kind: 'mod-done', id: '10' })).toBeNull();
    expect(describe({ kind: 'mod', id: '20' })).toEqual({ step: 'Mod 2 of 3: DayZ-Expansion-Bundle', series: { index: 2, count: 3 } });
    // The second one timed out; SteamCMD went on with the third.
    expect(describe({ kind: 'mod', id: '30' })).toMatchObject({ series: { index: 2, count: 3 } });
    expect(describe({ kind: 'mod-done', id: '30' })).toBeNull();

    expect(describe({ kind: 'attempt', attempt: 2, attempts: 3 })).toEqual({ step: 'Downloading the remaining mods (attempt 2 of 3)' });
    expect(describe({ kind: 'mod', id: '20' })).toEqual({
      step: 'Mod 3 of 3: DayZ-Expansion-Bundle (attempt 2 of 3)',
      series: { index: 3, count: 3 },
    });
  });
});
