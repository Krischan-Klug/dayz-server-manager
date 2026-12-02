import { isDeepStrictEqual } from 'node:util';
import { messageOf } from '../shared/format.js';
import type { Delivery, Hook, HookEventType, HookInput, HookUpdate } from '../shared/hooks.js';
import type { EventData } from '../shared/types.js';
import type { Fetch } from '../steam/workshop.js';
import { createStatus, editStatus, eventRequest, statusEmbed, TEST_TEXT, type HookSignal, type Outgoing, type ServerSnapshot } from './format.js';
import { HookQueue, type Sent } from './queue.js';
import type { HookStore, StoredHook } from './store.js';

/** The live status message is edited at most this often. */
const STATUS_MS = 60_000;

interface HooksOptions {
  store: HookStore;
  /** The instance's name, for the footer and the payload */
  instance: () => string;
  /** The server, for the live status message */
  server: () => ServerSnapshot;
  log: (text: string) => void;
  fetch?: Fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

/**
 * The one dispatcher of outgoing hooks: every history event and the player signals arrive here and
 * go to the enabled hooks subscribed to them, each hook with its own queue. Nothing here blocks or
 * throws into the caller. Discord hooks can also keep one live status message up to date.
 */
export class Hooks {
  private readonly queues = new Map<string, HookQueue>();
  private readonly last = new Map<string, Delivery>();
  /** The status content each hook shows, as last sent */
  private readonly shown = new Map<string, string>();
  private readonly showing = new Set<string>();
  private readonly fetchFn: Fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => Date;
  private timer?: NodeJS.Timeout;

  constructor(private readonly options: HooksOptions) {
    this.fetchFn = options.fetch ?? ((url, init) => fetch(url, init));
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? (() => new Date());
  }

  /** Starts the live status messages; the first update follows after a minute, once the server's state is known. */
  start(): void {
    this.timer = setInterval(() => void this.updateStatus(), STATUS_MS);
  }

  /** Stops the live status messages without a last update. */
  stop(): void {
    clearInterval(this.timer);
  }

  list(): Hook[] {
    return this.options.store.list().map((hook) => this.view(hook));
  }

  create(input: HookInput): Hook {
    return this.view(this.options.store.create(input));
  }

  /** Left-out fields stay as they are. `changed` says whether anything did change. */
  update(id: string, changes: HookUpdate): { hook: Hook; changed: boolean } {
    const before = this.options.store.get(id);
    const hook = this.options.store.update(id, changes);
    this.shown.delete(id);
    return { hook: this.view(hook), changed: !isDeepStrictEqual(before, hook) };
  }

  remove(id: string): void {
    this.options.store.remove(id);
    this.queues.get(id)?.clear();
    for (const map of [this.queues, this.last, this.shown]) map.delete(id);
  }

  /** Whether an enabled hook wants this event, so its source can save the work otherwise. */
  subscribes(type: HookEventType): boolean {
    return this.options.store.list().some((hook) => hook.enabled && hook.events.includes(type));
  }

  /** Hands an event to every enabled hook subscribed to it. */
  emit(type: HookEventType, text: string, data: EventData = {}): void {
    const hooks = this.options.store.list().filter((hook) => hook.enabled && hook.events.includes(type));
    if (hooks.length === 0) return;
    let instance: string;
    try {
      instance = this.options.instance();
    } catch (error) {
      return this.options.log(`Hooks not sent for "${text}": ${messageOf(error)}`);
    }
    const signal: HookSignal = { type, text, at: this.now().toISOString(), data };
    for (const hook of hooks) void this.send(hook, eventRequest(hook, signal, instance));
  }

  /** Sends a test through the hook, enabled or not, and answers with the outcome. */
  async test(id: string): Promise<Delivery> {
    const hook = this.options.store.get(id);
    const signal: HookSignal = { type: 'test', text: TEST_TEXT, at: this.now().toISOString(), data: {} };
    const { ok, detail } = await this.send(hook, eventRequest(hook, signal, this.options.instance()));
    return { at: this.now().toISOString(), ok, detail };
  }

  /** Brings every live status message up to date where its content changed. Never rejects. */
  async updateStatus(): Promise<void> {
    try {
      const hooks = this.options.store.list().filter((hook) => hook.kind === 'discord' && hook.enabled && hook.status);
      if (hooks.length === 0) return;
      const embed = statusEmbed(this.options.server());
      await Promise.all(hooks.map((hook) => this.showStatus(hook, embed)));
    } catch (error) {
      this.options.log(`Live status not updated: ${messageOf(error)}`);
    }
  }

  /** Edits the hook's status message, or creates it when there is none or Discord no longer knows it. */
  private async showStatus(hook: StoredHook, embed: object): Promise<void> {
    const content = JSON.stringify(embed);
    if (this.shown.get(hook.id) === content || this.showing.has(hook.id)) return;
    this.showing.add(hook.id);
    try {
      const at = this.now().toISOString();
      if (hook.statusMessage) {
        const edited = await this.send(hook, editStatus(hook.url, hook.statusMessage, embed, at));
        if (edited.ok) this.shown.set(hook.id, content);
        if (edited.status !== 404) return;
      }
      const created = await this.send(hook, createStatus(hook.url, embed, at));
      const id = (created.body as { id?: unknown } | null)?.id;
      if (!created.ok || typeof id !== 'string' || !/^\d+$/.test(id)) return;
      this.options.store.setStatusMessage(hook.id, id);
      this.shown.set(hook.id, content);
    } finally {
      this.showing.delete(hook.id);
    }
  }

  /** Queues a request of the hook and keeps its outcome. */
  private async send(hook: StoredHook, request: Outgoing): Promise<Sent> {
    let queue = this.queues.get(hook.id);
    if (!queue) this.queues.set(hook.id, (queue = new HookQueue({ fetch: this.fetchFn, sleep: this.sleep })));
    const sent = await queue.send(request);
    // A removed hook keeps no outcome.
    if (this.queues.get(hook.id) !== queue) return sent;
    // A lasting failure is logged once.
    if (!sent.ok && this.last.get(hook.id)?.detail !== sent.detail) this.options.log(`Hook "${hook.name}" failed: ${sent.detail}`);
    this.last.set(hook.id, { at: this.now().toISOString(), ok: sent.ok, detail: sent.detail });
    return sent;
  }

  private view({ id, name, kind, url, events, enabled, secret, status }: StoredHook): Hook {
    return { id, name, kind, host: new URL(url).host, events, enabled, secretSet: secret !== '', status, last: this.last.get(id) ?? null };
  }
}
