// The hooks as the API shows and takes them, and the events they can subscribe to, shared by the
// manager and the UI.
import { EVENT_INFO, EVENT_TYPES, SIGNAL_TYPES, type EventGroup } from './events.js';

/** Every event a hook can subscribe to: the history's event types and the signals. */
export const HOOK_EVENTS = [...EVENT_TYPES, ...SIGNAL_TYPES] as const;
export type HookEventType = (typeof HOOK_EVENTS)[number];

export const HOOK_KINDS = ['discord', 'webhook'] as const;
/** `discord`: an embed through a Discord webhook; `webhook`: plain JSON to any URL. */
export type HookKind = (typeof HOOK_KINDS)[number];

/** The longest name of a hook. */
export const MAX_HOOK_NAME = 60;
/** The longest secret a webhook signs with. */
export const MAX_HOOK_SECRET = 200;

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
