import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { LogEntry, Status } from '../../src/shared/types';

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Loads data once, again every `intervalMs` when given, and again whenever `key` changes.
 * The previous data stays in place while a reload runs.
 */
export function useLoad<T>(load: () => Promise<T>, intervalMs?: number, key?: unknown) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const loadRef = useRef(load);
  loadRef.current = load;
  const latest = useRef(0);

  const reload = useCallback(async () => {
    // A slow answer to an older request must not overwrite a newer one.
    const request = ++latest.current;
    try {
      const result = await loadRef.current();
      if (request !== latest.current) return;
      setData(result);
      setError(undefined);
    } catch (cause) {
      if (request === latest.current) setError(messageOf(cause));
    }
  }, []);

  useEffect(() => {
    void reload();
    if (!intervalMs) return;
    const timer = setInterval(() => void reload(), intervalMs);
    return () => clearInterval(timer);
  }, [reload, intervalMs, key]);

  return { data, error, reload, setData };
}

/** The current time, updated every `intervalMs`. */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

// --- Routing ---------------------------------------------------------------

function useHash(): string {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const onChange = () => setHash(window.location.hash);
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return hash;
}

/** The path segments of the hash route: `#/config/files?path=x` is `['config', 'files']`. */
export function useRoute(): string[] {
  return useHash().replace(/^#\/?/, '').split('?')[0]!.split('/');
}

/** The query of the hash route: `#/config/files?path=x` has `path` = `x`. */
export function useRouteQuery(): URLSearchParams {
  return new URLSearchParams(useHash().split('?')[1] ?? '');
}

/** Replaces the query of the hash route in place, without a new history entry. */
export function replaceRouteQuery(query: URLSearchParams): void {
  const route = window.location.hash.split('?')[0]!;
  const search = query.toString();
  history.replaceState(history.state, '', search ? `${route}?${search}` : route);
  // replaceState fires no event of its own.
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

// --- Notifications ---------------------------------------------------------

type Notify = (text: string, kind?: 'ok' | 'error') => void;
const NotifyContext = createContext<Notify>(() => {});
export const useNotify = () => useContext(NotifyContext);

export function NotifyProvider({ children }: { children: ReactNode }) {
  const [note, setNote] = useState<{ text: string; kind: 'ok' | 'error' }>();
  const timer = useRef<number>(undefined);

  const notify = useCallback<Notify>((text, kind = 'ok') => {
    setNote({ text, kind });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setNote(undefined), kind === 'error' ? 8000 : 3000);
  }, []);

  return (
    <NotifyContext.Provider value={notify}>
      {children}
      {note && (
        <div className={`toast ${note.kind}`} role="status">
          {note.text}
        </div>
      )}
    </NotifyContext.Provider>
  );
}

/** Runs an async action with a pending flag and reports the outcome as a notification. */
export function useAction() {
  const notify = useNotify();
  const [pending, setPending] = useState(false);

  const run = useCallback(
    async (action: () => Promise<unknown>, success?: string): Promise<boolean> => {
      setPending(true);
      try {
        await action();
        if (success) notify(success);
        return true;
      } catch (cause) {
        notify(messageOf(cause), 'error');
        return false;
      } finally {
        setPending(false);
      }
    },
    [notify],
  );

  return { run, pending };
}

// --- Server status ---------------------------------------------------------

export const StatusContext = createContext<{ status?: Status; refresh: () => Promise<void> }>({ refresh: async () => {} });
/** The server status, polled once for the whole UI. */
export const useStatus = () => useContext(StatusContext).status;
/** Fetches the status right away, e.g. after an action changed it. */
export const useRefreshStatus = () => useContext(StatusContext).refresh;

// --- Live log --------------------------------------------------------------

/** Keeps the newest `limit` entries of each source, like the server does. */
function trimPerSource(entries: LogEntry[], limit: number): LogEntry[] {
  const kept: Record<string, number> = {};
  return entries.filter((_, index) => {
    const { source } = entries[entries.length - 1 - index]!;
    return (kept[source] = (kept[source] ?? 0) + 1) <= limit;
  });
}

/** Subscribes to the log stream. Entries are applied once per frame to keep bursts cheap. */
export function useLogs(limit = 1500): LogEntry[] {
  const [entries, setEntries] = useState<LogEntry[]>([]);

  useEffect(() => {
    const source = new EventSource('/api/logs');
    let buffer: LogEntry[] = [];
    let frame = 0;

    const flush = () => {
      frame = 0;
      const batch = buffer;
      buffer = [];
      setEntries((previous) => trimPerSource([...previous, ...batch], limit));
    };
    // The server replays its history on every (re)connect.
    source.onopen = () => {
      buffer = [];
      setEntries([]);
    };
    source.onmessage = (event) => {
      buffer.push(JSON.parse(event.data as string) as LogEntry);
      frame ||= requestAnimationFrame(flush);
    };
    return () => {
      source.close();
      cancelAnimationFrame(frame);
    };
  }, [limit]);

  return entries;
}
