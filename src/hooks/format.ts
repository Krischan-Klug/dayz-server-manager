// What hooks send: Discord embeds, the JSON of plain webhooks and its signature. No I/O.
import { createHmac } from 'node:crypto';
import { EVENT_INFO, type Severity } from '../shared/events.js';
import { type HookEventType } from '../shared/hooks.js';
import { reasonText } from '../shared/restart.js';
import { STATE_LABELS, type EventData, type RestartPlan, type ServerState } from '../shared/types.js';
import type { StoredHook } from './store.js';

/** What a hook sends: an event of the history, a signal, or the test the UI asks for. */
export interface HookEvent {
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

const STATE_SEVERITY: Record<ServerState, Severity> = {
  running: 'good',
  starting: 'warning',
  updating: 'warning',
  stopping: 'warning',
  stopped: 'neutral',
};

/** Discord's limits: title 256, description 4096, field value 1024 characters. */
const cut = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit - 1)}…` : text);

const infoOf = (type: HookEvent['type']) => (type === 'test' ? { label: 'Test', severity: 'neutral' as const } : EVENT_INFO[type]);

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
function discordMessage(event: HookEvent, instance: string): object {
  const { label, severity } = infoOf(event.type);
  const { by } = event.data;
  return {
    embeds: [
      {
        title: cut(label, 256),
        description: cut(event.text, 4096),
        ...(typeof by === 'string' && { fields: [{ name: 'By', value: cut(by, 1024), inline: true }] }),
        color: COLOURS[severity],
        footer: { text: cut(instance, 2048) },
        timestamp: event.at,
      },
    ],
    allowed_mentions: { parse: [] },
  };
}

/** The JSON a plain webhook receives. */
const webhookPayload = (event: HookEvent, instance: string) => ({
  event: event.type,
  text: event.text,
  at: event.at,
  instance,
  data: event.data,
});

function request(method: Outgoing['method'], url: string, body: string, headers: Record<string, string> = {}): Outgoing {
  return { method, url, body, headers: { 'content-type': 'application/json', 'user-agent': 'dayz-server-manager', ...headers } };
}

/** The request that delivers an event through a hook. */
export function eventRequest(hook: StoredHook, event: HookEvent, instance: string): Outgoing {
  if (hook.kind === 'discord') return request('POST', hook.url, JSON.stringify(discordMessage(event, instance)));
  const body = JSON.stringify(webhookPayload(event, instance));
  return request('POST', hook.url, body, hook.secret ? signed(body, hook.secret, event.at) : {});
}

/** The live status as an embed, without its time: equal embeds need no edit. */
export function statusEmbed(server: ServerSnapshot): object {
  const [label, severity] = [STATE_LABELS[server.state], STATE_SEVERITY[server.state]];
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
