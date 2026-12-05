import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import type { ServerController } from '../server/controller.js';
import { plural } from '../shared/format.js';
import { RESTART_PLAN_MINUTES } from '../shared/limits.js';
import { activeModules } from '../shared/modules.js';
import { SERVER_ACTIONS, type RconAnswer, type RestartPlan, type ServerAction, type Status } from '../shared/types.js';
import { allow } from './access.js';
import { rconText } from './changes.js';
import { detached, shortText, type Services } from './routes.js';

/**
 * Why the action would change nothing: a start of a game that runs, a stop of one that is down and
 * not about to be started again. Null for an action that does something; while another operation
 * runs, `manual` refuses with its own answer.
 */
function changesNothing(action: ServerAction, controller: ServerController): string | null {
  if (controller.busy) return null;
  if (action === 'start' && controller.runStatus().startedAt !== null) return 'The server is already running';
  if (action === 'stop' && !controller.up) return 'The server is not running';
  return null;
}

/** The server and its restarts: the status, start, stop and restart, the restart plan, updates and RCon. */
export function serverRoutes(app: FastifyInstance, { store, controller, maintenance, events }: Services): void {
  const { record } = events;

  app.get('/api/health', allow('public'), async () => ({ ok: true }));

  app.get('/api/status', allow('view'), async (): Promise<Status> => {
    const { instance, content } = store.load();
    return { name: instance.name, maxPlayers: instance.maxPlayers, mission: content.mission, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, modules: activeModules(content), ...controller.status(), ...maintenance.status() };
  });

  app.post('/api/server/:action', allow('server'), async (request, reply) => {
    const { action } = z.object({ action: z.enum(SERVER_ACTIONS) }).parse(request.params);
    const refusal = changesNothing(action, controller);
    if (refusal) throw new HttpError(409, refusal);
    return detached(reply, maintenance.act(action));
  });

  app.post('/api/restart/plan', allow('server'), async (request): Promise<{ restart: RestartPlan | null }> => {
    const { minutes } = z.object({ minutes: z.number().int().min(RESTART_PLAN_MINUTES.min).max(RESTART_PLAN_MINUTES.max) }).parse(request.body);
    const restart = maintenance.planManual(minutes);
    if (restart) record('changed', `Restart planned in ${plural(minutes, 'minute')}`);
    return { restart };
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
