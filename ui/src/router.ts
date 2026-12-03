// The hash routing of the UI, with its guard for unsaved changes. Free of `window`, so it is tested
// with a fake history; `navigation.tsx` connects it to the browser.

/** The part of `window.history` the router uses. */
export interface RouterHistory {
  readonly state: unknown;
  replaceState(state: unknown, unused: string, url?: string): void;
  go(delta: number): void;
}

interface RouterOptions {
  history: RouterHistory;
  /** The address bar; `hash` is the route */
  location: { readonly hash: string };
  /** Asks whether to leave a page with unsaved changes; null when nothing guards them */
  confirmLeave: () => (() => Promise<boolean>) | null;
  hasUnsaved: () => boolean;
}

export interface Router {
  /** The hash the UI shows; it lags behind the address while a route change waits for an answer */
  current(): string;
  subscribe(listener: () => void): () => void;
  /** To be called on every `hashchange` of the window */
  onHashChange(): void;
  /** Replaces the query of the route in place, without a new history entry */
  replaceQuery(query: URLSearchParams): void;
}

/** The route without its query: `#/config/files?path=x` is `#/config/files`. */
export const pathOf = (hash: string) => hash.split('?')[0]!;

const indexOf = (state: unknown) => (state as { index?: number } | null)?.index;

/*
 * Every history entry the app shows carries its index in `history.state`. A route change that is
 * cancelled is undone by stepping back by the same distance the browser moved, instead of
 * rewriting entries: so Back never needs a second press, and no entry ends up with another page's
 * address.
 */
export function createRouter({ history, location, confirmLeave, hasUnsaved }: RouterOptions): Router {
  let current = location.hash;
  const listeners = new Set<() => void>();
  const show = (hash: string) => {
    current = hash;
    listeners.forEach((listener) => listener());
  };

  if (indexOf(history.state) === undefined) history.replaceState({ ...(history.state as object | null), index: 0 }, '');
  /** The entry the UI shows, and the one the browser is at; they differ only while a question is open */
  let shown = indexOf(history.state)!;
  let at = shown;
  let asking = false;

  const onHashChange = () => {
    const from = at;
    let index = indexOf(history.state);
    // A new entry, from a link or a typed address, follows the one the browser was at.
    if (index === undefined) {
      index = from + 1;
      history.replaceState({ index }, '');
    }
    at = index;
    const next = location.hash;
    // While the question is open the browser stays on the entry it was asked about; the step back
    // there arrives here too and needs nothing.
    if (asking) {
      if (index !== from) history.go(from - index);
      at = from;
      return;
    }
    if (next === current) return;
    const confirm = confirmLeave();
    // Asked for every other address, also one that differs only in its query: what a query means
    // is the page's business, and it may name what is being edited, like the open file of the file
    // editor. A page that only notes something in its query uses `replaceQuery`, which asks nothing.
    if (!confirm || !hasUnsaved()) {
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
  };

  return {
    current: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    onHashChange,
    replaceQuery: (query) => {
      const route = pathOf(current);
      const search = query.toString();
      const hash = search ? `${route}?${search}` : route;
      history.replaceState(history.state, '', hash);
      show(hash);
    },
  };
}
