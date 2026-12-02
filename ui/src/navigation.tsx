import { useEffect, useSyncExternalStore } from 'react';
import { createRouter, pathOf } from './router';

// --- Unsaved changes ---------------------------------------------------------

/** Every form and editor that holds changes not saved yet. */
const unsaved = new Set<symbol>();

export const hasUnsaved = () => unsaved.size > 0;

/** Reports unsaved changes of a form or editor while `dirty` is true and it is mounted. */
export function useUnsaved(dirty: boolean): void {
  useEffect(() => {
    if (!dirty) return;
    const id = Symbol('unsaved');
    unsaved.add(id);
    return () => void unsaved.delete(id);
  }, [dirty]);
}

/** Asks before a route change drops unsaved changes; set while the app shell is mounted. */
let confirmLeave: (() => Promise<boolean>) | null = null;

/**
 * Guards unsaved changes against leaving by link, through the history and by closing the tab,
 * until the returned function is called. `confirm` asks the user.
 */
export function guardLeaving(confirm: () => Promise<boolean>): () => void {
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    if (hasUnsaved()) event.preventDefault();
  };
  confirmLeave = confirm;
  window.addEventListener('beforeunload', onBeforeUnload);
  return () => {
    confirmLeave = null;
    window.removeEventListener('beforeunload', onBeforeUnload);
  };
}

// --- Routing -----------------------------------------------------------------

const router = createRouter({ history: window.history, location: window.location, confirmLeave: () => confirmLeave, hasUnsaved });
window.addEventListener('hashchange', router.onHashChange);

const useHash = () => useSyncExternalStore(router.subscribe, router.current);

/** The path segments of the hash route: `#/config/files?path=x` is `['config', 'files']`. */
export function useRoute(): string[] {
  return pathOf(useHash()).replace(/^#\/?/, '').split('/');
}

/** The query of the hash route: `#/config/files?path=x` has `path` = `x`. */
export function useRouteQuery(): URLSearchParams {
  return new URLSearchParams(useHash().split('?')[1] ?? '');
}

/** Replaces the query of the hash route in place, without a new history entry. */
export const replaceRouteQuery = (query: URLSearchParams) => router.replaceQuery(query);
