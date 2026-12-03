import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { actingAs, unattended } from './actor.js';
import { EventLog } from './events.js';
import { EVENT_HISTORY } from './shared/events.js';
import { type EventData, type ServerEvent } from './shared/types.js';
import { tempFile } from './testing.js';


describe('EventLog', () => {
  it('records events to the log and the file, lists newest first and keeps only the newest', () => {
    const file = tempFile('events.jsonl');
    const logs: string[] = [];
    const heard: [ServerEvent, EventData][] = [];
    let second = 0;
    const events = new EventLog(file, (text) => logs.push(text), () => new Date(Date.UTC(2026, 11, 1, 0, 0, second++)));
    events.subscribe((event, data) => heard.push([event, data]));

    events.record('started', 'Server started');
    events.record('wiped', 'Wiped: world and players.', { scope: 'all' });
    expect(logs).toEqual(['Server started', 'Wiped: world and players.']);
    // The structured fields reach the listeners, not the history.
    expect(heard.map(([event, data]) => [event.type, data])).toEqual([
      ['started', {}],
      ['wiped', { scope: 'all' }],
    ]);
    expect(events.list(1)).toEqual([{ at: '2026-12-01T00:00:01.000Z', type: 'wiped', text: 'Wiped: world and players.' }]);
    expect(new EventLog(file, () => {}).list(50).map((event) => event.type)).toEqual(['wiped', 'started']);

    for (let i = 0; i < EVENT_HISTORY; i++) events.record('backup', `Backup created: ${i}`);
    const reloaded = new EventLog(file, () => {});
    expect(reloaded.list(EVENT_HISTORY * 2)).toHaveLength(EVENT_HISTORY);
    expect(reloaded.list(1)[0]?.text).toBe(`Backup created: ${EVENT_HISTORY - 1}`);
  });

  it('appends to its file and rewrites it with the kept events once it holds twice as many', () => {
    const file = tempFile('events.jsonl');
    const events = new EventLog(file, () => {});
    const lines = () => fs.readFileSync(file, 'utf8').trim().split('\n').length;
    for (let i = 0; i < 2 * EVENT_HISTORY; i++) events.record('backup', `Backup created: ${i}`);
    expect(lines()).toBe(2 * EVENT_HISTORY);
    events.record('backup', 'Backup created: last');
    expect(lines()).toBe(EVENT_HISTORY);
    expect(new EventLog(file, () => {}).list(1)[0]?.text).toBe('Backup created: last');
  });

  it('names the user of the work that caused an event, also after awaits and timers, but not the manager\'s own work', async () => {
    const file = tempFile('events.jsonl');
    const heard: EventData[] = [];
    const events = new EventLog(file, () => {});
    events.subscribe((_, data) => heard.push(data));

    await actingAs('mia', async () => {
      events.record('kicked', 'Kicked Ann', { name: 'Ann' });
      await new Promise((resolve) => setTimeout(resolve, 1));
      events.record('stopped', 'Server stopped');
      unattended(() => events.record('crashed', 'Crashed. Starting again in 10 s'));
    });
    events.record('started', 'Server started');

    expect(events.list(4).map(({ type, by }) => [type, by])).toEqual([
      ['started', undefined],
      ['crashed', undefined],
      ['stopped', 'mia'],
      ['kicked', 'mia'],
    ]);
    expect(heard[0]).toEqual({ name: 'Ann', by: 'mia' });
    expect(heard[2]).toEqual({});
    expect(new EventLog(file, () => {}).list(1)[0]).not.toHaveProperty('by');
  });

  it('lists the newest events of a group, filtered before the limit', () => {
    const events = new EventLog(tempFile('events.jsonl'), () => {});
    events.record('started', 'Server started');
    events.record('changed', 'Changed serverDZ.cfg');
    events.record('crashed', 'Crashed. Starting again in 10 s');
    for (let i = 0; i < 5; i++) events.record('backup', `Backup created: ${i}`);

    expect(events.list(2, 'Server').map((event) => event.type)).toEqual(['crashed', 'started']);
    expect(events.list(10, 'Config').map((event) => event.text)).toEqual(['Changed serverDZ.cfg']);
    expect(events.list(10, 'Players')).toEqual([]);
    expect(events.list(2).map((event) => event.type)).toEqual(['backup', 'backup']);
  });

  it('leaves out lines of the file it cannot show: broken ones and unknown event types', () => {
    const file = tempFile('events.jsonl');
    const line = (type: string) => JSON.stringify({ at: '2026-11-01T10:00:00.000Z', type, text: type });
    fs.writeFileSync(file, [line('started'), 'not json', line('gone-in-this-version'), '', line('stopped')].join('\n'));
    expect(new EventLog(file, () => {}).list(10).map((event) => event.type)).toEqual(['stopped', 'started']);
  });

  it('keeps the crash report of a crash in the history', () => {
    const file = tempFile('events.jsonl');
    const events = new EventLog(file, () => {});
    events.record('crashed', 'Crashed. Starting again in 10 s', { report: '2026-12-01_10-00-00.md' });
    events.record('crashed', 'Crashed. Starting again in 10 s');
    expect(new EventLog(file, () => {}).list(2).map((event) => event.report)).toEqual([undefined, '2026-12-01_10-00-00.md']);
  });

  it('never throws: keeps the events in memory, tells the listeners and logs a failing write once', () => {
    const blocker = tempFile('events.jsonl');
    fs.writeFileSync(blocker, '');
    // The history's folder is a file: every write fails.
    const file = path.join(blocker, 'events.jsonl');
    const logs: string[] = [];
    const heard: string[] = [];
    const events = new EventLog(file, (text) => logs.push(text));
    events.subscribe((event) => heard.push(event.text));
    events.subscribe(() => {
      throw new Error('listener broke');
    });

    expect(() => events.record('crashed', 'Crashed. Starting again in 10 s')).not.toThrow();
    expect(() => events.record('started', 'Server started')).not.toThrow();
    expect(heard).toEqual(['Crashed. Starting again in 10 s', 'Server started']);
    expect(events.list(5).map((event) => event.type)).toEqual(['started', 'crashed']);
    expect(logs.filter((text) => text.startsWith('Event history could not be written'))).toHaveLength(1);
    expect(logs.filter((text) => text === 'Event listener failed: listener broke')).toHaveLength(2);
  });
});
