// What hooks send: Discord embeds, the JSON of plain webhooks and its signature. No I/O.
import { createHmac } from 'node:crypto';
import { EVENT_INFO, type Severity } from '../shared/events.js';
import { type HookEventType } from '../shared/hooks.js';
import { reasonText } from '../shared/restart.js';
import type { EventData, RestartPlan, ServerState } from '../shared/types.js';
import type { StoredHook } from './store.js';

/** Something to send: an event, or the test the UI asks for. */
export interface HookSignal {
  type: HookEventType | 'test';
  text: string;
  at: string;
  data: EventData;
}

/** One HTTP request of a hook. */
export interface Outgoing {
  method: 'POST' | 'PATCH';
  url: string;
  headers: Record<string, string>;
  body: string;
}

/** The server as the live status message shows it. */
export interface ServerSnapshot {
  name: string;
  state: ServerState;
  /** Null while RCon is not connected */
  players: number | null;
  maxPlayers: number;
  restart: RestartPlan | null;
  build: string | null;
}

export const TEST_TEXT = 'Test from the DayZ server manager';

const COLOURS: Record<Severity, number> = { neutral: 0x95a5a6, good: 0x2ecc71, warning: 0xf1a400, failure: 0xe74c3c };

const STATES: Record<ServerState, { label: string; severity: Severity }> = {
  running: { label: 'Running', severity: 'good' },
  starting: { label: 'Starting', severity: 'warning' },
  updating: { label: 'Updating', severity: 'warning' },
  stopping: { label: 'Stopping', severity: 'warning' },
  stopped: { label: 'Stopped', severity: 'neutral' },
};

/** Discord's limits: title 256, description 4096, field value 1024 characters. */
const cut = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit - 1)}…` : text);

const infoOf = (type: HookSignal['type']) => (type === 'test' ? { label: 'Test', severity: 'neutral' as const } : EVENT_INFO[type]);

/**
 * The headers that sign a webhook request: the time it was made in unix seconds, and
 * `sha256=<hex>`, the HMAC-SHA256 of `<timestamp>.<raw body>` with the hook's secret. The time in
 * the signature lets a receiver refuse a request that is replayed later.
 */
function signed(body: string, secret: string, at: string): Record<string, string> {
  const timestamp = String(Math.floor(Date.parse(at) / 1000));
  return {
    'x-signature-timestamp': timestamp,
    'x-signature-256': `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`,
  };
}

/** A Discord message with one embed, naming the user who caused the event; it never pings anyone. */
function discordMessage(signal: HookSignal, instance: string): object {
  const { label, severity } = infoOf(signal.type);
  const { by } = signal.data;
  return {
    embeds: [
      {
        title: cut(label, 256),
        description: cut(signal.text, 4096),
        ...(typeof by === 'string' && { fields: [{ name: 'By', value: cut(by, 1024), inline: true }] }),
        color: COLOURS[severity],
        footer: { text: cut(instance, 2048) },
        timestamp: signal.at,
      },
    ],
    allowed_mentions: { parse: [] },
  };
}

/** The JSON a plain webhook receives. */
const webhookPayload = (signal: HookSignal, instance: string) => ({
  event: signal.type,
  text: signal.text,
  at: signal.at,
  instance,
  data: signal.data,
});

function request(method: Outgoing['method'], url: string, body: string, headers: Record<string, string> = {}): Outgoing {
  return { method, url, body, headers: { 'content-type': 'application/json', 'user-agent': 'dayz-server-manager', ...headers } };
}

/** The request that delivers a signal through a hook. */
export function eventRequest(hook: StoredHook, signal: HookSignal, instance: string): Outgoing {
  if (hook.kind === 'discord') return request('POST', hook.url, JSON.stringify(discordMessage(signal, instance)));
  const body = JSON.stringify(webhookPayload(signal, instance));
  return request('POST', hook.url, body, hook.secret ? signed(body, hook.secret, signal.at) : {});
}

/** The live status as an embed, without its time: equal embeds need no edit. */
export function statusEmbed(server: ServerSnapshot): object {
  const { label, severity } = STATES[server.state];
  const restart = server.restart && `<t:${Math.floor(Date.parse(server.restart.at) / 1000)}:t>, ${reasonText(server.restart.reasons)}`;
  return {
    title: cut(server.name, 256),
    color: COLOURS[severity],
    fields: [
      { name: 'State', value: label, inline: true },
      { name: 'Players', value: `${server.players ?? '–'} / ${server.maxPlayers}`, inline: true },
      { name: 'Game build', value: server.build ?? '–', inline: true },
      { name: 'Next restart', value: cut(restart ?? 'None planned', 1024) },
    ],
  };
}

/** Creates the live status message; `wait` makes Discord answer with the message and its id. */
export function createStatus(url: string, embed: object, at: string): Outgoing {
  const target = new URL(url);
  target.searchParams.set('wait', 'true');
  return request('POST', target.toString(), statusBody(embed, at));
}

/** Replaces the content of the live status message. */
export function editStatus(url: string, messageId: string, embed: object, at: string): Outgoing {
  const target = new URL(url);
  target.pathname = `${target.pathname.replace(/\/+$/, '')}/messages/${messageId}`;
  return request('PATCH', target.toString(), statusBody(embed, at));
}

const statusBody = (embed: object, at: string) =>
  JSON.stringify({ embeds: [{ ...embed, footer: { text: 'Updated' }, timestamp: at }], allowed_mentions: { parse: [] } });
