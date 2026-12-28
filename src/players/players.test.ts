import fs from 'node:fs';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { parsePlayers, type RconPlayer } from '../server/rcon.js';
import { DEFAULT_INSTANCE } from '../shared/defaults.js';
import type { InstanceConfig, ServerState } from '../shared/types.js';
import { testFolder } from '../testing.js';
import { AccessLists } from './access.js';
import { Announcer } from './announcer.js';
import { Bans, guidOf, parseBans } from './bans.js';
import { battlEyeGuid, playerId } from './ids.js';
import { KnownPlayers } from './known.js';
import { ScheduledMessages } from './messages.js';
import { PlayerTracker, type PlayerRef } from './tracker.js';

// Made-up players.
const STEAM_ID = '76561190000000001';
const GUID_A = '0123456789abcdef0123456789abcdef';
const GUID_B = 'fedcba9876543210fedcba9876543210';

const { at, put, text } = testFolder();

describe('player IDs', () => {
  it('derives the BattlEye GUID and the game player ID from a Steam64 ID', () => {
    expect(battlEyeGuid(STEAM_ID)).toBe('8bbad58d9432569bd027e6c7346a95d3');
    expect(playerId(STEAM_ID)).toBe('WZp_byq7TJ985mzZG0hKuPk86Hve32JiIAxUJDAAmQE=');
    expect(guidOf(` ${STEAM_ID} `)).toBe(battlEyeGuid(STEAM_ID));
    expect(guidOf(GUID_A.toUpperCase())).toBe(GUID_A);
    expect(() => guidOf('7656119')).toThrow('Expected a BattlEye GUID');
  });
});

describe('PlayerTracker', () => {
  const rconPlayer = (slot: number, guid: string, name: string): RconPlayer => ({ slot, guid, name, ping: 30, lobby: false });

  function tracker() {
    const tracked = new PlayerTracker(() => new Date('2026-12-01T10:00:00Z'));
    const seen: string[] = [];
    tracked.on('joined', ({ slot, name }) => seen.push(`joined ${slot} ${name}`));
    tracked.on('left', ({ slot, name }) => seen.push(`left ${slot} ${name}`));
    return { tracked, seen };
  }

  it('takes over who is online at first without events, then follows joins and leaves', () => {
    const { tracked, seen } = tracker();
    const adopted: PlayerRef[][] = [];
    tracked.onAdopted((players) => adopted.push(players));
    tracked.sync([rconPlayer(0, GUID_A, 'Early')]);
    expect(seen).toEqual([]);
    expect(tracked.list()).toEqual([{ slot: 0, guid: GUID_A, name: 'Early', ping: 30, lobby: false, since: '2026-12-01T10:00:00.000Z' }]);
    expect(adopted).toEqual([[{ slot: 0, guid: GUID_A, name: 'Early', since: '2026-12-01T10:00:00.000Z' }]]);

    tracked.message('Player #1 Late (10.0.0.7:2304) connected');
    expect(seen).toEqual([]);
    tracked.message(`Player #1 Late - BE GUID: ${GUID_B}`);
    tracked.message('Player #0 Early disconnected');
    tracked.message('Player #0 Early disconnected');
    expect(seen).toEqual(['joined 1 Late', 'left 0 Early']);
    expect(tracked.list().map((player) => player.name)).toEqual(['Late']);

    // The poll agrees, then corrects a lost message: Late is gone, someone else took the slot.
    tracked.sync([rconPlayer(1, GUID_B, 'Late')]);
    tracked.sync([rconPlayer(1, GUID_A, 'Next')]);
    expect(seen.slice(2)).toEqual(['left 1 Late', 'joined 1 Next']);

    tracked.message(`Player #1 Next (${GUID_A}) has been kicked by BattlEye: Admin Kick (Spam)`);
    tracked.message(`Verified GUID (${GUID_B}) of player #2 Again`);
    tracked.clear();
    expect(seen.slice(4)).toEqual(['left 1 Next', 'joined 2 Again', 'left 2 Again']);
    expect(tracked.list()).toEqual([]);
  });

  it('joins a player once, whether BattlEye only names the GUID or also verifies it', () => {
    const { tracked, seen } = tracker();
    tracked.sync([]);
    tracked.message(`Player #4 Twice - BE GUID: ${GUID_A}`);
    tracked.message(`Verified GUID (${GUID_A}) of player #4 Twice`);
    expect(seen).toEqual(['joined 4 Twice']);
  });

  it('reads the players output without addresses, unverified GUIDs included', () => {
    const output = [
      'Players on server:',
      '[#] [IP Address]:[Port] [Ping] [GUID] [Name]',
      '---',
      `3   10.0.0.5:2304    42   ${GUID_A}(?) New Guy (Lobby)`,
      '4   10.0.0.6:2304    0    - Still Connecting (Lobby)',
      '(2 players in total)',
    ].join('\n');
    const players = parsePlayers(output);
    expect(players).toEqual([{ slot: 3, ping: 42, guid: GUID_A, name: 'New Guy', lobby: true }]);

    const { tracked, seen } = tracker();
    tracked.sync([]);
    tracked.sync(players);
    expect(seen).toEqual(['joined 3 New Guy']);
  });
});

describe('KnownPlayers', () => {
  it('keeps names and times, drops the oldest beyond its capacity and writes after a delay', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => void vi.useRealTimers());
    let now = new Date('2026-12-01T10:00:00Z');
    const known = new KnownPlayers(at('players.json'), () => {}, { capacity: 2, writeDelayMs: 10, now: () => now });
    const player = (guid: string, name: string): PlayerRef => ({ slot: 0, guid, name, since: now.toISOString() });
    const alpha = player(GUID_A, 'Alpha');
    known.joined(alpha);
    now = new Date('2026-12-01T11:00:00Z');
    known.left({ ...alpha, name: 'Alpha2' });
    known.joined(player(GUID_B, 'Bravo'));
    expect(known.get(GUID_A)).toEqual({ guid: GUID_A, name: 'Alpha2', names: ['Alpha', 'Alpha2'], lastSeen: '2026-12-01T11:00:00.000Z', sessions: 1, playtimeMs: 3_600_000 });
    expect(known.search('alpha', 10).map((found) => found.guid)).toEqual([GUID_A]);
    expect(known.search('', 10).map((found) => found.name)).toEqual(['Bravo', 'Alpha2']);
    expect(fs.existsSync(at('players.json'))).toBe(false);

    known.joined(player('c'.repeat(32), 'Charlie'));
    expect(known.get(GUID_A)).toBeUndefined();
    vi.advanceTimersByTime(10);
    const saved = new KnownPlayers(at('players.json'), () => {});
    expect(saved.search('', 10).map((found) => found.name)).toEqual(['Charlie', 'Bravo']);
    expect(text('players.json')).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
  });

  it('counts sessions and time connected, and carries sessions going over a restart of the manager', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => void vi.useRealTimers());
    let now = new Date('2026-12-01T10:00:00Z');
    const open = () => new KnownPlayers(at('players.json'), () => {}, { writeDelayMs: 10, now: () => now });
    const ref = (guid: string, name: string, since: string): PlayerRef => ({ slot: 0, guid, name, since });

    const first = open();
    first.joined(ref(GUID_A, 'Alpha', '2026-12-01T10:00:00.000Z'));
    first.joined(ref(GUID_B, 'Bravo', '2026-12-01T10:00:00.000Z'));
    now = new Date('2026-12-01T10:30:00Z');
    first.left(ref(GUID_B, 'Bravo', '2026-12-01T10:00:00.000Z'));
    // A session going counts up to now.
    expect(first.get(GUID_A)).toMatchObject({ sessions: 1, playtimeMs: 1_800_000 });
    // The manager stops at 10:45 and is back at 11:00; the game ran on, Alpha is still there, Bravo is not.
    now = new Date('2026-12-01T10:45:00Z');
    first.flush(true);
    now = new Date('2026-12-01T11:00:00Z');
    const second = open();
    second.adopt([ref(GUID_A, 'Alpha', '2026-12-01T11:00:00.000Z')]);
    expect(second.get(GUID_A)).toMatchObject({ sessions: 1, playtimeMs: 3_600_000 });

    now = new Date('2026-12-01T12:00:00Z');
    second.left(ref(GUID_A, 'Alpha', '2026-12-01T11:00:00.000Z'));
    expect(second.get(GUID_A)).toMatchObject({ sessions: 1, playtimeMs: 7_200_000 });
    expect(second.get(GUID_B)).toMatchObject({ sessions: 1, playtimeMs: 1_800_000 });

    // A session the file does not know begins at the adoption; one whose player is gone ends when the file was written.
    now = new Date('2026-12-01T13:00:00Z');
    second.joined(ref(GUID_B, 'Bravo', '2026-12-01T13:00:00.000Z'));
    second.flush(true);
    now = new Date('2026-12-01T15:00:00Z');
    const third = open();
    third.adopt([ref('c'.repeat(32), 'Charlie', '2026-12-01T15:00:00.000Z')]);
    expect(third.get(GUID_B)).toMatchObject({ sessions: 2, playtimeMs: 1_800_000 });
    expect(third.get('c'.repeat(32))).toMatchObject({ sessions: 1, playtimeMs: 0 });

    // Sorted over all players, not only the last seen; equal ones last seen first.
    expect(third.search('', 10, 'playtime').map((found) => found.name)).toEqual(['Alpha', 'Bravo', 'Charlie']);
    expect(third.search('', 2, 'playtime').map((found) => found.name)).toEqual(['Alpha', 'Bravo']);
    expect(third.search('', 10, 'sessions').map((found) => found.name)).toEqual(['Bravo', 'Charlie', 'Alpha']);
  });

  it('counts no time while the game was down, also when the manager restarts meanwhile', () => {
    let now = new Date('2026-12-01T10:00:00Z');
    const open = () => new KnownPlayers(at('players.json'), () => {}, { now: () => now });
    const first = open();
    first.joined({ slot: 0, guid: GUID_A, name: 'Alpha', since: now.toISOString() });
    // Both go down after an hour; the manager is back two days later, and once more, before the game is.
    now = new Date('2026-12-01T11:00:00Z');
    first.flush(true);
    now = new Date('2026-12-03T11:00:00Z');
    const second = open();
    expect(second.get(GUID_A)?.playtimeMs).toBe(3_600_000);
    second.flush(true);
    const third = open();
    third.adopt([]);
    expect(third.get(GUID_A)).toMatchObject({ sessions: 1, playtimeMs: 3_600_000 });
  });

  it('moves a file it cannot read aside instead of overwriting it', () => {
    fs.writeFileSync(at('broken.json'), '[{"broken"');
    const logs: string[] = [];
    const known = new KnownPlayers(at('broken.json'), (line) => logs.push(line), { writeDelayMs: 0 });
    expect(known.search('', 10)).toEqual([]);
    expect(text('broken.json.unreadable')).toBe('[{"broken"');
    expect(fs.existsSync(at('broken.json'))).toBe(false);
    expect(logs).toEqual([expect.stringContaining('the old file is now')]);
  });
});

describe('Announcer', () => {
  it('fills the placeholders and sends one line', async () => {
    const sent: string[] = [];
    const settings: InstanceConfig = { ...DEFAULT_INSTANCE, name: 'Test Server', maxPlayers: 40 };
    let next: Date | null = new Date(2026, 11, 1, 22, 0);
    const announcer = new Announcer({
      command: async (command) => {
        sent.push(command);
        return '';
      },
      settings: () => settings,
      playersOnline: () => 3,
      nextRestart: () => next,
    });
    await announcer.broadcast('{serverName}: {players}/{maxPlayers}, restart at {nextRestart} {unknown}');
    next = null;
    await announcer.tell(4, 'Hi {name},\n  restart {nextRestart}', { name: 'Ann' });
    await announcer.broadcast('   ');
    await announcer.broadcast('x'.repeat(300));
    expect(sent).toEqual(['say -1 Test Server: 3/40, restart at 22:00 {unknown}', 'say 4 Hi Ann, restart -', `say -1 ${'x'.repeat(200)}`]);
  });
});

describe('Bans', () => {
  const BANS = [
    'GUID Bans:',
    '[#] [GUID] [Minutes left] [Reason]',
    '----------------------------------------',
    `0  ${GUID_A}    perm   Cheating`,
    `1 ${GUID_B} 90`,
    '',
    'IP Bans:',
    '[#] [IP Address] [Minutes left] [Reason]',
    '----------------------------------------------',
    '2   10.0.0.9    -1 Spam bot',
  ].join('\n');

  it('parses the bans output, whatever the spacing', () => {
    expect(parseBans(BANS)).toEqual([
      { index: 0, kind: 'guid', id: GUID_A, minutesLeft: null, reason: 'Cheating' },
      { index: 1, kind: 'guid', id: GUID_B, minutesLeft: 90, reason: '' },
      { index: 2, kind: 'ip', id: '10.0.0.9', minutesLeft: null, reason: 'Spam bot' },
    ]);
    expect(parseBans('GUID Bans:\n[#] [GUID] [Minutes left] [Reason]\n----\n\nIP Bans:\n[#] [IP Address] [Minutes left] [Reason]\n----')).toEqual([]);
  });

  it('reads and writes battleye/bans.txt while the server is stopped', async () => {
    const now = new Date('2026-12-01T10:00:00Z');
    const seconds = now.getTime() / 1000;
    const server = { busy: false, status: () => ({ state: 'stopped' as ServerState, rconConnected: false }), command: async () => '' };
    put('server/battleye/bans.txt', `${GUID_A} -1 Cheating\n${GUID_B} ${seconds - 60} Over\n10.0.0.9 ${seconds + 600} Spam\n`);
    const bans = new Bans(at('server'), server, () => now);

    expect(await bans.list()).toEqual([
      { index: 0, kind: 'guid', id: GUID_A, minutesLeft: null, reason: 'Cheating' },
      { index: 2, kind: 'ip', id: '10.0.0.9', minutesLeft: 10, reason: 'Spam' },
    ]);
    await bans.add('c'.repeat(32), 60, 'Rule\n2');
    expect(text('server/battleye/bans.txt').split('\n').at(-2)).toBe(`${'c'.repeat(32)} ${seconds + 3600} Rule 2`);

    await expect(bans.remove(0, GUID_B)).rejects.toThrow('changed');
    await bans.remove(0, GUID_A);
    expect(text('server/battleye/bans.txt')).not.toContain(GUID_A);
    expect((await bans.list()).map((ban) => ban.id)).toEqual(['10.0.0.9', 'c'.repeat(32)]);

    server.busy = true;
    await expect(bans.add(GUID_A, 0, '')).rejects.toThrow('Another operation');
    const starting = new Bans(at('server'), { ...server, status: () => ({ state: 'starting', rconConnected: false }) });
    await expect(starting.list()).rejects.toThrow('RCon is not connected');
  });
});

describe('AccessLists', () => {
  const HEADER = '//Players not included in the whitelist.txt won\'t be able to connect to this server.\n//For comments use the // prefix.\n\n1111111111112222222222222333333333XXXXXXAAAA\t//Example of a character ID\n';
  const OTHER_ID = `${'A'.repeat(43)}=`;

  it('keeps the stock header, writes notes as comments and remembers Steam64 IDs added here', () => {
    put('server/whitelist.txt', `${HEADER}${OTHER_ID} //Old friend\n`);
    const access = new AccessLists(at('server'));
    expect(access.whitelist()).toEqual([{ id: OTHER_ID, note: 'Old friend', steam64: null }]);

    const saved = access.setWhitelist([
      { id: OTHER_ID, note: 'Old friend' },
      { id: STEAM_ID, note: 'Added here' },
      { id: playerId(STEAM_ID), note: 'Twice' },
    ]);
    expect(saved).toEqual([
      { id: OTHER_ID, note: 'Old friend', steam64: null },
      { id: playerId(STEAM_ID), note: 'Added here', steam64: STEAM_ID },
    ]);
    expect(text('server/whitelist.txt')).toBe(`${HEADER}${OTHER_ID}\t//Old friend\n${playerId(STEAM_ID)}\t//${STEAM_ID} Added here\n`);

    // A Steam64 ID that does not belong to the entry is only a note.
    put('server/whitelist.txt', `${OTHER_ID}\t//${STEAM_ID}\n`);
    expect(access.whitelist()).toEqual([{ id: OTHER_ID, note: STEAM_ID, steam64: null }]);
    expect(() => access.setWhitelist([{ id: 'short', note: '' }])).toThrow('expected a Steam64 ID');
  });

  it('reads and writes the priority queue as Steam64 IDs separated by semicolons', () => {
    const access = new AccessLists(at('server'));
    expect(access.priority()).toEqual([]);
    expect(access.setPriority([STEAM_ID, '76561190000000002', STEAM_ID])).toEqual([STEAM_ID, '76561190000000002']);
    expect(text('server/priority.txt')).toBe(`${STEAM_ID};76561190000000002`);
    expect(() => access.setPriority(['123'])).toThrow('expected a Steam64 ID');
  });
});

describe('ScheduledMessages', () => {
  const started = new Date('2026-12-01T10:00:00Z');
  const minutes = (count: number) => new Date(started.getTime() + count * 60_000);

  function setup(recurring: InstanceConfig['messages']['recurring'], welcome = '') {
    let now = started;
    const server: { startedAt: string | null; playersOnline: number | null } = { startedAt: started.toISOString(), playersOnline: 2 };
    let next: Date | null = null;
    const sent: string[] = [];
    const tracker = new PlayerTracker();
    const settings: InstanceConfig = { ...DEFAULT_INSTANCE, restart: { ...DEFAULT_INSTANCE.restart, warnMinutes: [15, 5, 1] }, messages: { welcome, recurring } };
    const messages = new ScheduledMessages({
      settings: () => settings,
      server: () => server,
      nextRestart: () => next,
      announcer: {
        broadcast: async (text) => void sent.push(`all: ${text}`),
        tell: async (slot, text, extra) => void sent.push(`${slot}: ${text.replace('{name}', extra?.name ?? '')}`),
      },
      tracker,
      log: () => {},
      now: () => now,
    });
    const tick = async (at: Date) => {
      now = at;
      await messages.tick();
    };
    return { server, sent, tracker, tick, setNext: (date: Date | null) => (next = date) };
  }

  it('sends recurring messages counted from the start, skipped while nobody is online or a restart is close', async () => {
    const { server, sent, tick, setNext } = setup([
      { text: 'Every 10', everyMinutes: 10, enabled: true },
      { text: 'Off', everyMinutes: 10, enabled: false },
    ]);
    await tick(minutes(1));
    await tick(minutes(9));
    expect(sent).toEqual([]);
    await tick(minutes(10));
    await tick(minutes(11));
    expect(sent).toEqual(['all: Every 10']);

    server.playersOnline = 0;
    await tick(minutes(20));
    server.playersOnline = 3;
    await tick(minutes(25));
    expect(sent).toHaveLength(1);

    // Inside the last warning (1 min) of a restart, but not inside the earlier ones.
    setNext(minutes(30.5));
    await tick(minutes(30));
    setNext(minutes(44));
    await tick(minutes(40));
    expect(sent).toEqual(['all: Every 10', 'all: Every 10']);

    // A new start counts again.
    setNext(null);
    server.startedAt = minutes(45).toISOString();
    await tick(minutes(50));
    await tick(minutes(55));
    expect(sent).toHaveLength(3);
  });

  it('welcomes a player who joins, by name and to him alone', async () => {
    const { sent, tracker } = setup([], 'Welcome {name}!');
    tracker.sync([]);
    tracker.message(`Player #5 Rookie - BE GUID: ${GUID_A}`);
    await vi.waitFor(() => expect(sent).toEqual(['5: Welcome Rookie!']));
  });
});
