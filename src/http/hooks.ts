import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import type { RecordEvent } from '../events.js';
import type { Hooks } from '../hooks/hooks.js';
import { HOOK_EVENTS, HOOK_KINDS, MAX_HOOK_NAME, MAX_HOOK_SECRET, type Delivery, type Hook, type HookInput, type HookUpdate } from '../shared/hooks.js';
import { allow } from './access.js';

const hookInput = z.object({
  name: z.string().trim().min(1).max(MAX_HOOK_NAME),
  kind: z.enum(HOOK_KINDS),
  url: z.url({ protocol: /^https?$/ }).max(2000),
  events: z.array(z.enum(HOOK_EVENTS)).max(HOOK_EVENTS.length),
  enabled: z.boolean(),
  secret: z.string().max(MAX_HOOK_SECRET).optional(),
  status: z.boolean().optional(),
}) satisfies z.ZodType<HookInput>;
const hookUpdate = hookInput.partial() satisfies z.ZodType<HookUpdate>;
const idParams = z.object({ id: z.string() });

/** Addresses of this machine and of private networks: the manager's own network neighbours, the runner among them. */
const INTERNAL = new BlockList();
for (const [network, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16]] as const) {
  INTERNAL.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10]] as const) INTERNAL.addSubnet(network, prefix, 'ipv6');

/** Whether an address is internal; an IPv4 address written as IPv6 counts as the IPv4 one. */
function internal(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped) return INTERNAL.check(mapped, 'ipv4');
  return INTERNAL.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');
}

/**
 * Refuses a hook URL whose host is or resolves to an address of this machine or a private network,
 * unless such hooks are allowed: a hook must not become a way to reach the services next to the
 * manager. Checked when the URL is saved; a name that resolves elsewhere later is not checked again.
 */
async function checkHost(url: string): Promise<void> {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  let addresses: string[];
  try {
    addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((entry) => entry.address);
  } catch {
    throw new HttpError(400, `${host} cannot be resolved`);
  }
  if (addresses.some(internal)) {
    throw new HttpError(400, `${host} is an address of this machine or a private network. Set ALLOW_PRIVATE_HOOKS=true to allow such hooks.`);
  }
}

/** The outgoing hooks: `/api/hooks/...`. URLs and secrets go in, never out, also not into the history. */
export function hookRoutes(app: FastifyInstance, hooks: Hooks, record: RecordEvent, allowPrivate: boolean): void {
  const nameOf = (id: string) => hooks.list().find((hook) => hook.id === id)?.name;
  const checked = async (url: string | undefined) => {
    if (url !== undefined && !allowPrivate) await checkHost(url);
  };

  app.get('/api/hooks', allow('config'), async (): Promise<Hook[]> => hooks.list());

  app.post('/api/hooks', allow('config'), async (request): Promise<Hook> => {
    const input = hookInput.parse(request.body);
    await checked(input.url);
    const hook = hooks.create(input);
    record('changed', `Hook added: ${hook.name}`);
    return hook;
  });

  /** Left-out fields stay as they are; an empty secret removes it. */
  app.patch('/api/hooks/:id', allow('config'), async (request): Promise<Hook> => {
    const { id } = idParams.parse(request.params);
    const before = nameOf(id);
    const changes = hookUpdate.parse(request.body);
    await checked(changes.url);
    const { hook, changed } = hooks.update(id, changes);
    if (changed) record('changed', `Hook changed: ${before === hook.name ? hook.name : `${before}, now ${hook.name}`}`);
    return hook;
  });

  app.delete('/api/hooks/:id', allow('config'), async (request) => {
    const { id } = idParams.parse(request.params);
    const name = nameOf(id);
    hooks.remove(id);
    record('changed', `Hook removed: ${name}`);
    return { ok: true };
  });

  /** Sends a test through the hook and answers with the outcome. */
  app.post('/api/hooks/:id/test', allow('config'), async (request): Promise<Delivery> => hooks.test(idParams.parse(request.params).id));
}
