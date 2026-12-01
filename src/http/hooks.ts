import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Hooks } from '../hooks/hooks.js';
import { HOOK_EVENTS, HOOK_KINDS, type Delivery, type Hook, type HookInput, type HookUpdate } from '../shared/hooks.js';
import { allow } from './access.js';

const hookInput = z.object({
  name: z.string().trim().min(1).max(60),
  kind: z.enum(HOOK_KINDS),
  url: z.url({ protocol: /^https?$/ }).max(2000),
  events: z.array(z.enum(HOOK_EVENTS)).max(HOOK_EVENTS.length),
  enabled: z.boolean(),
  secret: z.string().max(200).optional(),
  status: z.boolean().optional(),
});
const idParams = z.object({ id: z.string() });
const config = allow('config');

/** The outgoing hooks: `/api/hooks/...`. URLs and secrets go in, never out. */
export function hookRoutes(app: FastifyInstance, hooks: Hooks): void {
  app.get('/api/hooks', config, async (): Promise<Hook[]> => hooks.list());

  app.post('/api/hooks', config, async (request): Promise<Hook> => hooks.create(hookInput.parse(request.body) satisfies HookInput));

  /** Left-out fields stay as they are; an empty secret removes it. */
  app.put('/api/hooks/:id', config, async (request): Promise<Hook> =>
    hooks.update(idParams.parse(request.params).id, hookInput.partial().parse(request.body) satisfies HookUpdate),
  );

  app.delete('/api/hooks/:id', config, async (request) => {
    hooks.remove(idParams.parse(request.params).id);
    return { ok: true };
  });

  /** Sends a test through the hook and answers with the outcome. */
  app.post('/api/hooks/:id/test', config, async (request): Promise<Delivery> => hooks.test(idParams.parse(request.params).id));
}
