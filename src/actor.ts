import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * The user on whose behalf work runs. It follows the work through every await and timer it
 * starts, so an event recorded at the end of a long operation still names who started it.
 */
const current = new AsyncLocalStorage<string>();

/** Runs `task` on behalf of the user `name`. */
export const actingAs = <T>(name: string, task: () => T): T => current.run(name, task);

/** The user the current work runs for, undefined for the manager's own work. */
export const actor = (): string | undefined => current.getStore();

/**
 * Runs `task` as the manager's own work, also when a request set it off: what it records, and
 * what it schedules for later, names nobody.
 */
export const unattended = <T>(task: () => T): T => current.exit(task);
