import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_INSTANCE } from './config/defaults.js';
import type { InstanceConfig } from './config/schema.js';
import { EventLog } from './events.js';
import { DiscordNotifier } from './notify.js';
import type { ServerEvent } from './shared/types.js';
import type { Fetch } from './steam/workshop.js';

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dzm-')), 'events.jsonl');

describe('EventLog', () => {
  it('records events to the log and the file, lists newest first and keeps the newest 500', () => {
    const file = tmpFile();
    const logs: string[] = [];
    const heard: ServerEvent[] = [];
    let second = 0;
    const events = new EventLog(file, (text) => logs.push(text), () => new Date(Date.UTC(2026, 11, 1, 0, 0, second++)));
    events.subscribe((event) => heard.push(event));

    events.record('started', 'Server started');
    events.record('crashed', 'Crashed, restarting in 10 s');
    expect(logs).toEqual(['Server started', 'Crashed, restarting in 10 s']);
    expect(heard.map((event) => event.type)).toEqual(['started', 'crashed']);
    expect(events.list(1)).toEqual([{ at: '2026-12-01T00:00:01.000Z', type: 'crashed', text: 'Crashed, restarting in 10 s' }]);
    expect(new EventLog(file, () => {}).list(50).map((event) => event.type)).toEqual(['crashed', 'started']);

    for (let i = 0; i < 500; i++) events.record('backup', `Backup created: ${i}`);
    const reloaded = new EventLog(file, () => {});
    expect(reloaded.list(1000)).toHaveLength(500);
    expect(reloaded.list(1)[0]?.text).toBe('Backup created: 499');
    expect(fs.readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(500);
  });

  it('never throws: keeps the events in memory, tells the listeners and logs a failing write once', () => {
    const blocker = tmpFile();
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

    expect(() => events.record('crashed', 'Crashed, restarting in 10 s')).not.toThrow();
    expect(() => events.record('started', 'Server started')).not.toThrow();
    expect(heard).toEqual(['Crashed, restarting in 10 s', 'Server started']);
    expect(events.list(5).map((event) => event.type)).toEqual(['started', 'crashed']);
    expect(logs.filter((text) => text.startsWith('Event history could not be written'))).toHaveLength(1);
    expect(logs.filter((text) => text === 'Event listener failed: listener broke')).toHaveLength(2);
  });
});

describe('DiscordNotifier', () => {
  const event = (type: ServerEvent['type'], text: string): ServerEvent => ({ at: '', type, text });

  function setup(notifications: Partial<InstanceConfig['notifications']>, respond: () => Promise<Response> = async () => new Response(null, { status: 204 })) {
    const posts: { url: string; body: unknown }[] = [];
    const logs: string[] = [];
    const fetchFn: Fetch = async (url, init) => {
      posts.push({ url, body: JSON.parse(String(init.body)) });
      return respond();
    };
    const settings = { ...DEFAULT_INSTANCE, name: 'Sahrani', notifications: { ...DEFAULT_INSTANCE.notifications, ...notifications } };
    return { notifier: new DiscordNotifier({ settings: () => settings, log: (text) => logs.push(text), fetch: fetchFn }), posts, logs };
  }

  it('posts the enabled event types to the webhook', async () => {
    const { notifier, posts } = setup({ discordWebhook: 'https://discord.test/hook', events: ['crashed'] });
    await notifier.notify(event('started', 'Server started'));
    await notifier.notify(event('crashed', 'Crashed, restarting in 10 s'));
    expect(posts).toEqual([{ url: 'https://discord.test/hook', body: { content: 'Sahrani: Crashed, restarting in 10 s' } }]);
  });

  it('is off without a webhook and logs failures instead of throwing', async () => {
    const off = setup({ discordWebhook: '' });
    await off.notifier.notify(event('crashed', 'x'));
    expect(off.posts).toEqual([]);
    await expect(off.notifier.test()).rejects.toThrow('No Discord webhook');

    const failing = setup({ discordWebhook: 'https://discord.test/hook' }, async () => new Response(null, { status: 404 }));
    await failing.notifier.notify(event('crashed', 'x'));
    expect(failing.logs).toEqual(['Discord notification failed: Discord answered with HTTP 404']);
    await expect(failing.notifier.test()).rejects.toThrow('HTTP 404');

    const offline = setup({ discordWebhook: 'https://discord.test/hook' }, () => Promise.reject(new Error('offline')));
    await offline.notifier.notify(event('crashed', 'x'));
    expect(offline.logs).toEqual(['Discord notification failed: Discord is not reachable: offline']);
  });
});
