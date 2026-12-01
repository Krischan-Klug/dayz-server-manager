import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import { writeSecretFile } from '../secrets.js';
import { HOOK_EVENTS, HOOK_KINDS, type HookInput, type HookUpdate } from '../shared/hooks.js';

const storedHook = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(HOOK_KINDS),
  /** Carries the token: never leaves the manager */
  url: z.string(),
  events: z.array(z.enum(HOOK_EVENTS)),
  enabled: z.boolean(),
  /** Webhook only, empty for none */
  secret: z.string(),
  /** Discord only: keeps a live status message */
  status: z.boolean(),
  /** Id of the live status message once it exists */
  statusMessage: z.string().regex(/^\d+$/).nullable(),
});

export type StoredHook = z.infer<typeof storedHook>;

/** What a kind does not use is cleared; events keep the order of the list. */
const normalised = (hook: StoredHook): StoredHook => ({
  ...hook,
  events: HOOK_EVENTS.filter((type) => hook.events.includes(type)),
  secret: hook.kind === 'webhook' ? hook.secret : '',
  status: hook.kind === 'discord' && hook.status,
});

/**
 * The outgoing hooks in `hooks.json` in the manager's secrets volume, since their URLs carry
 * tokens. Written whole and atomically on every change; entries are replaced, never changed.
 */
export class HookStore {
  private hooks: StoredHook[];

  constructor(private readonly file: string) {
    this.hooks = fs.existsSync(file) ? z.array(storedHook).parse(JSON.parse(fs.readFileSync(file, 'utf8'))) : [];
  }

  list(): readonly StoredHook[] {
    return this.hooks;
  }

  get(id: string): StoredHook {
    const hook = this.hooks.find((candidate) => candidate.id === id);
    if (!hook) throw new HttpError(404, 'Hook not found');
    return hook;
  }

  create(input: HookInput): StoredHook {
    const hook = normalised({ ...input, id: randomUUID(), secret: input.secret ?? '', status: input.status ?? false, statusMessage: null });
    this.save([...this.hooks, hook]);
    return hook;
  }

  /** Left-out fields stay. A new URL or kind forgets the status message, which belongs to the old webhook. */
  update(id: string, changes: HookUpdate): StoredHook {
    const before = this.get(id);
    const given = Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined)) as HookUpdate;
    const moved = (given.url !== undefined && given.url !== before.url) || (given.kind !== undefined && given.kind !== before.kind);
    const hook = normalised({ ...before, ...given, statusMessage: moved ? null : before.statusMessage });
    this.save(this.hooks.map((other) => (other.id === id ? hook : other)));
    return hook;
  }

  remove(id: string): void {
    this.get(id);
    this.save(this.hooks.filter((hook) => hook.id !== id));
  }

  /** Remembers the live status message of a hook that still exists. */
  setStatusMessage(id: string, statusMessage: string | null): void {
    if (!this.hooks.some((hook) => hook.id === id)) return;
    this.save(this.hooks.map((hook) => (hook.id === id ? { ...hook, statusMessage } : hook)));
  }

  private save(next: StoredHook[]): void {
    writeSecretFile(this.file, `${JSON.stringify(next, null, 2)}\n`);
    this.hooks = next;
  }
}
