// What every mod module shares: the refusal while its mod is not in the mod list, and the one way it
// changes the files its mod keeps.
import type { FastifyReply } from 'fastify';
import { HttpError } from '../errors.js';
import { detached, type Services } from '../http/routes.js';
import { activeModules, MODULES, type ModuleId } from '../shared/modules.js';

/** Refuses while the module's mod is not in the mod list. Its routes exist anyway, so their access levels are checked on boot. */
export function ensureActive({ store }: Pick<Services, 'store'>, module: ModuleId): void {
  if (!activeModules(store.load().content).includes(module)) throw new HttpError(409, `${MODULES[module].title} is not in the mod list`);
}

/**
 * Changes files a mod reads and writes itself while the game runs, after the route has checked the
 * request: right away while the game is down, answered with `answer()`; while it runs, as an
 * operation by hand that stops the game, writes and starts it again (`202`), since the mod would
 * overwrite the change or never read it. `write` reads what it changes anew, after the stop, and
 * calls `changing` right before it writes the first file.
 */
export async function changeModFiles<T>(
  { controller, maintenance }: Pick<Services, 'controller' | 'maintenance'>,
  reply: FastifyReply,
  operation: string,
  write: (changing: () => void) => void,
  answer: () => T,
): Promise<T | FastifyReply> {
  if (controller.busy) throw new HttpError(409, 'Another operation is in progress');
  if (!controller.up) {
    write(() => {});
    return answer();
  }
  return detached(reply, maintenance.manual(() => controller.whileStopped(operation, async (changing) => write(changing))));
}
