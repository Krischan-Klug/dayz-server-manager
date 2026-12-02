// What hooks can send, and the group and severity of every event for the history and the hooks,
// shared by the manager and the UI.
import { EVENT_TYPES } from './types.js';

/** Signals hooks can subscribe to that are not kept in the event history. */
export const SIGNAL_TYPES = ['player-joined', 'player-left', 'player-killed'] as const;

/** Every event a hook can subscribe to: the history's event types and the signals. */
export const HOOK_EVENTS = [...EVENT_TYPES, ...SIGNAL_TYPES] as const;
export type HookEventType = (typeof HOOK_EVENTS)[number];

export const HOOK_KINDS = ['discord', 'webhook'] as const;
/** `discord`: an embed through a Discord webhook; `webhook`: plain JSON to any URL. */
export type HookKind = (typeof HOOK_KINDS)[number];

/** Colour of an event in the history and of a Discord embed: `good` green, `warning` amber, `failure` red. */
export type Severity = 'neutral' | 'good' | 'warning' | 'failure';

/** Categories of events: the tag in the history and its filter, and the sections of a hook's events. */
export const EVENT_GROUPS = ['Server', 'Updates', 'Data', 'Players', 'Config', 'System'] as const;
export type EventGroup = (typeof EVENT_GROUPS)[number];

interface EventInfo {
  group: EventGroup;
  /** Short, for checkboxes and the title of a Discord embed */
  label: string;
  severity: Severity;
}

/** Every event once: its group, label and severity. */
export const EVENT_INFO: Record<HookEventType, EventInfo> = {
  started: { group: 'Server', label: 'Server started', severity: 'good' },
  stopped: { group: 'Server', label: 'Server stopped', severity: 'neutral' },
  restarted: { group: 'Server', label: 'Server restarted', severity: 'good' },
  crashed: { group: 'Server', label: 'Server crashed', severity: 'failure' },
  'start-failed': { group: 'Server', label: 'Start failed', severity: 'failure' },
  killed: { group: 'Server', label: 'Server killed', severity: 'failure' },
  unresponsive: { group: 'Server', label: 'Server not responding', severity: 'warning' },
  responsive: { group: 'Server', label: 'Server responds again', severity: 'good' },
  updated: { group: 'Updates', label: 'Updated', severity: 'good' },
  'update-failed': { group: 'Updates', label: 'Update failed', severity: 'failure' },
  backup: { group: 'Data', label: 'Backup created', severity: 'neutral' },
  restored: { group: 'Data', label: 'Backup restored', severity: 'warning' },
  imported: { group: 'Data', label: 'Config imported', severity: 'neutral' },
  wiped: { group: 'Data', label: 'World wiped', severity: 'warning' },
  kicked: { group: 'Players', label: 'Player kicked', severity: 'warning' },
  banned: { group: 'Players', label: 'Player banned', severity: 'warning' },
  unbanned: { group: 'Players', label: 'Player unbanned', severity: 'neutral' },
  'player-joined': { group: 'Players', label: 'Player joined', severity: 'neutral' },
  'player-left': { group: 'Players', label: 'Player left', severity: 'neutral' },
  'player-killed': { group: 'Players', label: 'Player killed', severity: 'warning' },
  changed: { group: 'Config', label: 'Config changed', severity: 'neutral' },
  'disk-low': { group: 'System', label: 'Low disk space', severity: 'warning' },
};

/** The events of a group, in the order of `HOOK_EVENTS`. */
export const eventsOf = (group: EventGroup): HookEventType[] => HOOK_EVENTS.filter((type) => EVENT_INFO[type].group === group);

/** The outcome of the last request a hook sent. */
export interface Delivery {
  at: string;
  ok: boolean;
  /** `HTTP 204`, or why it failed */
  detail: string;
}

/** A hook as the API shows it: never the URL or the secret. */
export interface Hook {
  id: string;
  name: string;
  kind: HookKind;
  /** The host of the URL */
  host: string;
  events: HookEventType[];
  enabled: boolean;
  /** Webhook only: requests are signed */
  secretSet: boolean;
  /** Discord only: keeps a live status message */
  status: boolean;
  /** Since the manager started */
  last: Delivery | null;
}

/** A new hook. */
export interface HookInput {
  name: string;
  kind: HookKind;
  url: string;
  events: HookEventType[];
  enabled: boolean;
  /** Webhook only; empty for none */
  secret?: string;
  /** Discord only */
  status?: boolean;
}

/** A change to a hook: left-out fields stay, `secret: ''` removes the secret. */
export type HookUpdate = Partial<HookInput>;
