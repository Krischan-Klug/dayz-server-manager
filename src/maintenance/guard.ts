/**
 * Keeps restarts from looping on an update that does not install. Remembers, per item (the game
 * or a mod id), the target a restart was attempted for and the target a cancelled restart
 * skipped. Such a target is not planned again on its own; a newer one is.
 *
 * Kept in memory only, on purpose: the manager keeps no state files beside the server's own. A
 * manager restart forgets it, which costs at most one more attempt of the same update.
 */
export class UpdateGuard {
  private readonly attempted = new Map<string, string>();
  private readonly skipped = new Map<string, string>();

  attempt(item: string, target: string): void {
    this.attempted.set(item, target);
  }

  skip(item: string, target: string): void {
    this.skipped.set(item, target);
  }

  /** Lets the item be planned again, when the user asks for it explicitly. */
  release(item: string): void {
    this.attempted.delete(item);
    this.skipped.delete(item);
  }

  /** Why an update of the item to `target` must not be planned on its own, null when it may. */
  hold(item: string, target: string): 'skipped' | 'failed' | null {
    if (this.skipped.get(item) === target) return 'skipped';
    if (this.attempted.get(item) === target) return 'failed';
    return null;
  }
}
