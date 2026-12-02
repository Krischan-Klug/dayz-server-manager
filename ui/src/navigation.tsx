import { useEffect, useSyncExternalStore } from 'react';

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

/** The hash the UI shows; it lags behind the address while a route change waits for an answer. */
let current = window.location.hash;
const listeners = new Set<() => void>();
const pathOf = (hash: string) => hash.split('?')[0]!;

function show(hash: string): void {
  current = hash;
  listeners.forEach((listener) => listener());
}

/*
 * Every history entry the app shows carries its index in `history.state`. A route change that is
 * cancelled is undone by stepping back by the same distance the browser moved, instead of
 * rewriting entries: so Back never needs a second press, and no entry ends up with another page's
 * address.
 */
const indexOf = (state: unknown) => (state as { index?: number } | null)?.index;
if (indexOf(history.state) === undefined) history.replaceState({ ...(history.state as object | null), index: 0 }, '');
/** The entry the UI shows, and the one the browser is at; they differ only while a question is open */
let shown = indexOf(history.state)!;
let at = shown;
let asking = false;

window.addEventListener('hashchange', () => {
  const from = at;
  let index = indexOf(history.state);
  // A new entry, from a link or a typed address, follows the one the browser was at.
  if (index === undefined) {
    index = from + 1;
    history.replaceState({ index }, '');
  }
  at = index;
  const next = window.location.hash;
  // While the question is open the browser stays on the entry it was asked about; the step back
  // there arrives here too and needs nothing.
  if (asking) {
    if (index !== from) history.go(from - index);
    at = from;
    return;
  }
  if (next === current) return;
  const confirm = confirmLeave;
  if (!confirm || !hasUnsaved() || pathOf(next) === pathOf(current)) {
    shown = index;
    return show(next);
  }
  // The address is ahead of the page until the user decides.
  asking = true;
  void confirm().then((leave) => {
    asking = false;
    if (leave) {
      shown = at;
      show(next);
    } else if (at !== shown) {
      // go(0) would reload the page and drop the changes the user just chose to keep.
      history.go(shown - at);
    }
  });
});

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

const useHash = () => useSyncExternalStore(subscribe, () => current);

/** The path segments of the hash route: `#/config/files?path=x` is `['config', 'files']`. */
export function useRoute(): string[] {
  return pathOf(useHash()).replace(/^#\/?/, '').split('/');
}

/** The query of the hash route: `#/config/files?path=x` has `path` = `x`. */
export function useRouteQuery(): URLSearchParams {
  return new URLSearchParams(useHash().split('?')[1] ?? '');
}

/** Replaces the query of the hash route in place, without a new history entry. */
export function replaceRouteQuery(query: URLSearchParams): void {
  const route = pathOf(current);
  const search = query.toString();
  const hash = search ? `${route}?${search}` : route;
  history.replaceState(history.state, '', hash);
  show(hash);
}
