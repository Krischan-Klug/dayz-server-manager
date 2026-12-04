import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { plural } from '../shared/format.js';
import { RESTART_PLAN_MINUTES } from '../shared/limits.js';
import type { RconAnswer, ServerAction, Status } from '../shared/types.js';
import { allow } from './access.js';
import { rconText } from './changes.js';
import { detached, shortText, type Services } from './routes.js';

/** The server and its restarts: the status, start, stop and restart, the restart plan, updates and RCon. */
export function serverRoutes(app: FastifyInstance, { store, controller, maintenance, events }: Services): void {
  const { record } = events;

  app.get('/api/health', allow('public'), async () => ({ ok: true }));

  app.get('/api/status', allow('view'), async (): Promise<Status> => {
    const { instance, content } = store.load();
    return { name: instance.name, maxPlayers: instance.maxPlayers, mission: content.mission, ...controller.status(), ...maintenance.status() };
  });

  app.post('/api/server/:action', allow('server'), async (request, reply) => {
    const { action } = z.object({ action: z.enum(['start', 'stop', 'restart'] satisfies ServerAction[]) }).parse(request.params);
    return detached(reply, maintenance.act(action));
  });

  app.post('/api/restart/plan', allow('server'), async (request) => {
    const { minutes } = z.object({ minutes: z.number().int().min(RESTART_PLAN_MINUTES.min).max(RESTART_PLAN_MINUTES.max) }).parse(request.body);
    maintenance.planManual(minutes);
    record('changed', `Restart planned in ${plural(minutes, 'minute')}`);
    return { ok: true };
  });

  app.delete('/api/restart/plan', allow('server'), async () => {
    await maintenance.cancel();
    record('changed', 'Planned restart cancelled');
    return { ok: true };
  });

  app.post('/api/updates/check', allow('server'), async () => maintenance.checkUpdates());

  app.post('/api/updates/apply', allow('server'), async () => {
    maintenance.applyUpdates();
    record('changed', 'Restart planned for the available updates');
    return { ok: true };
  });

  app.post('/api/rcon', allow('server'), async (request): Promise<RconAnswer> => {
    const { command } = z.object({ command: shortText }).parse(request.body);
    const response = await controller.command(command);
    record('changed', rconText(command));
    return { response };
  });
}
