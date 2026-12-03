import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../testing.js';
import { AdminLog, parseKill, type Kill } from './adminlog.js';

const ID = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde=';
const POS = 'pos=<1234.5, 6789.0, 12.3>';

describe('parseKill', () => {
  it('reads the deaths and nothing else, without IDs or positions', () => {
    const cases: [string, Kill | null][] = [
      [
        `12:00:01 | Player "Ann" (DEAD) (id=${ID} ${POS}) killed by Player "Bob the 2nd" (id=${ID} ${POS}) with M4-A1 from 120.46 meters`,
        { text: 'Ann was killed by Bob the 2nd with M4-A1 from 120 m', data: { victim: 'Ann', killer: 'Bob the 2nd', weapon: 'M4-A1', distance: 120.46 } },
      ],
      [
        `12:00:02 | Player "Ann" (DEAD) (id=${ID} ${POS}) killed by Player "Bob" (id=${ID} ${POS}) with Fists`,
        { text: 'Ann was killed by Bob with Fists', data: { victim: 'Ann', killer: 'Bob', weapon: 'Fists' } },
      ],
      [
        `12:00:03 | Player "Ann" (DEAD) (id=${ID} ${POS}) killed by ZmbM_PatrolNormal_Autumn`,
        { text: 'Ann was killed by ZmbM_PatrolNormal_Autumn', data: { victim: 'Ann', killer: 'ZmbM_PatrolNormal_Autumn' } },
      ],
      [
        `12:00:04 | Player "Ann" (DEAD) (id=${ID} ${POS}) died. Stats> Water: 120.5 Energy: 80.2 Bleed sources: 2`,
        { text: 'Ann died', data: { victim: 'Ann' } },
      ],
      [`12:00:05 | Player "Ann" (id=${ID} ${POS}) committed suicide\r`, { text: 'Ann committed suicide', data: { victim: 'Ann' } }],
      [`12:00:06 | Player "Ann" (id=${ID} ${POS})[HP: 0] hit by Player "Bob" (id=${ID} ${POS}) into Head(0) for 100 damage (Bullet_556x45) with M4-A1 from 120 meters`, null],
      [`12:00:07 | Player "Ann" (id=${ID} ${POS}) is unconscious`, null],
      [`12:00:08 | Player "Ann" (id=${ID}) is connecting`, null],
      ['AdminLog started on 2026-12-01 at 12:00:00', null],
    ];
    for (const [line, kill] of cases) expect(parseKill(line), line).toEqual(kill);
  });
});

describe('AdminLog', () => {
  const DEATH = (name: string) => `12:00:00 | Player "${name}" (DEAD) (id=${ID} ${POS}) died. Stats> Water: 1 Energy: 1 Bleed sources: 0\n`;

  function setup() {
    const dir = tempDir();
    const kills: string[] = [];
    // The manager's clock runs behind the files' times, so every start below is older than the files.
    const state = { startedAt: null as string | null, wanted: true, now: Date.now() - 600_000 };
    const adminLog = new AdminLog({
      serverDir: dir,
      startedAt: () => state.startedAt,
      wanted: () => state.wanted,
      onKill: (kill) => kills.push(kill.text),
      log: () => {},
      now: () => new Date(state.now),
    });
    fs.mkdirSync(path.join(dir, 'profiles'));
    const write = (name: string, text: string) => fs.appendFileSync(path.join(dir, 'profiles', name), text);
    return { adminLog, kills, state, write };
  }

  it('reads a running start from its end, a later start from its beginning, and only whole lines', async () => {
    const { adminLog, kills, state, write } = setup();
    // A run that was going before the manager started.
    state.startedAt = new Date(state.now - 60_000).toISOString();
    write('DayZServer_1.ADM', `AdminLog started\n${DEATH('Before')}`);
    await adminLog.poll();
    expect(kills).toEqual([]);

    write('DayZServer_1.ADM', `${DEATH('Ann')}${DEATH('Bob').trimEnd()}`);
    await adminLog.poll();
    expect(kills).toEqual(['Ann died']);
    write('DayZServer_1.ADM', '\n');
    await adminLog.poll();
    expect(kills).toEqual(['Ann died', 'Bob died']);

    // Stopped: nothing is read. Then a new start with its own file.
    state.startedAt = null;
    await adminLog.poll();
    state.now += 120_000;
    state.startedAt = new Date(state.now).toISOString();
    write('DayZServer_2.ADM', `AdminLog started\n${DEATH('Cid')}`);
    await adminLog.poll();
    expect(kills).toEqual(['Ann died', 'Bob died', 'Cid died']);
  });

  it('reads nothing while no hook wants the kills', async () => {
    const { adminLog, kills, state, write } = setup();
    state.wanted = false;
    state.startedAt = new Date(state.now).toISOString();
    write('DayZServer_1.ADM', DEATH('Ann'));
    await adminLog.poll();
    expect(kills).toEqual([]);

    // Wanted from now on: what is written already is not reported.
    state.wanted = true;
    state.now += 60_000;
    await adminLog.poll();
    write('DayZServer_1.ADM', DEATH('Bob'));
    await adminLog.poll();
    expect(kills).toEqual(['Bob died']);
  });
});
