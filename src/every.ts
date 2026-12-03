/**
 * Runs `task` every `ms` until the returned function is called, never two runs at once: a turn
 * that comes while the run before still goes is left out. A run that fails goes to `onError`, and
 * the next turn runs as usual.
 */
export function every(ms: number, task: () => Promise<void>, onError: (error: unknown) => void = () => {}): () => void {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void task()
      .catch(onError)
      .finally(() => (running = false));
  }, ms);
  return () => clearInterval(timer);
}
