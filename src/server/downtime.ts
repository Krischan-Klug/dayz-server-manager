/**
 * Work that needs the game stopped. It calls `changing` right before it changes anything on the
 * server; work that changes nothing, like a backup, never calls it.
 */
export type StoppedTask = (changing: () => void) => Promise<void>;

/** A task for the stopped game, with the sentence the status shows while it runs. */
export interface StoppedWork {
  operation: string;
  task: StoppedTask;
}

/** Runs work that needs the game stopped. */
export interface Downtime {
  /**
   * One exclusive operation: stops the game cleanly when it runs (or is about to be started again
   * after a crash), runs `task`, and starts the game again when it ran, unless `task` failed after
   * it began to change the server: then it stays stopped for someone to look. A failure of `task`
   * is the outcome either way.
   */
  whileStopped(operation: string, task: StoppedTask): Promise<void>;
  /**
   * Whether the game last ended on its own, with an exit code; false when a signal ended it (a
   * kill or a crash) or the server container lost it, so the world on disk may be half-written.
   * True when no end is known.
   */
  readonly cleanStop: boolean;
}
