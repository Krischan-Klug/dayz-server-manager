import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { can, type Permission } from '../../src/shared/roles';
import type { ConfigState, ContentConfig, InstanceConfig, LogEntry, Session, SessionUser, Status } from '../../src/shared/types';
import { api, ApiError, isStale, UNAUTHORIZED_EVENT } from './api';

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

// --- Toasts ----------------------------------------------------------------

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

/** Runs an async action with a pending flag and reports the outcome as a toast. */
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

// --- Session -----------------------------------------------------------------

export const UserContext = createContext<SessionUser | null>(null);

/** The signed-in user. */
export function useUser(): SessionUser {
  const user = useContext(UserContext);
  if (!user) throw new Error('Not signed in');
  return user;
}

/** Whether the signed-in user's role allows this; what it does not allow is not shown. */
export const useCan = (permission: Permission) => can(useUser().role, permission);

// --- Server status ---------------------------------------------------------

const POLL_MS = 2000;
/** Without an answer for this long, the manager counts as unreachable. */
const STALE_MS = 3 * POLL_MS;

interface StatusSnapshot {
  status: Status | undefined;
  /** The last status request succeeded, recently enough */
  reachable: boolean;
}

/** The server status, polled once for the whole UI. Components subscribe to the part they show. */
export class StatusStore {
  private snapshot: StatusSnapshot = { status: undefined, reachable: true };
  private readonly listeners = new Set<() => void>();
  private polling = false;
  private lastSuccess = Date.now();

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  readonly get = () => this.snapshot;

  /** Fetches the status now; does nothing while a request is on its way. */
  readonly poll = async (): Promise<void> => {
    if (this.polling) return;
    this.polling = true;
    try {
      const status = await api.status();
      this.lastSuccess = Date.now();
      // An unchanged status keeps its identity, so nothing re-renders for it.
      const same = JSON.stringify(status) === JSON.stringify(this.snapshot.status);
      this.set({ status: same ? this.snapshot.status : status, reachable: true });
    } catch (error) {
      // A lost session is not a lost manager; the login takes over.
      if (error instanceof ApiError && error.status === 401) this.lastSuccess = Date.now();
      else this.set({ reachable: false });
    } finally {
      this.polling = false;
    }
  };

  /** Polls until the returned function is called. */
  start(): () => void {
    this.lastSuccess = Date.now();
    void this.poll();
    const timer = setInterval(() => {
      if (Date.now() - this.lastSuccess > STALE_MS) this.set({ reachable: false });
      void this.poll();
    }, POLL_MS);
    return () => clearInterval(timer);
  }

  private set(changes: Partial<StatusSnapshot>): void {
    const next = { ...this.snapshot, ...changes };
    if (next.status === this.snapshot.status && next.reachable === this.snapshot.reachable) return;
    this.snapshot = next;
    this.listeners.forEach((listener) => listener());
  }
}

export const StatusContext = createContext<StatusStore | null>(null);

function useStatusStore(): StatusStore {
  const store = useContext(StatusContext);
  if (!store) throw new Error('No status store');
  return store;
}

/** A part of the status; the component re-renders only when that part changes. */
export function useStatusOf<T>(select: (snapshot: StatusSnapshot) => T): T {
  const store = useStatusStore();
  const selectRef = useRef(select);
  selectRef.current = select;
  const cache = useRef<{ value: T; json: string }>(undefined);

  const getSnapshot = useCallback(() => {
    const value = selectRef.current(store.get());
    const cached = cache.current;
    if (cached && Object.is(cached.value, value)) return cached.value;
    const json = JSON.stringify(value) ?? 'undefined';
    if (cached?.json === json) return cached.value;
    cache.current = { value, json };
    return value;
  }, [store]);

  return useSyncExternalStore(store.subscribe, getSnapshot);
}

/** The whole server status; re-renders on every change of it. */
export const useStatus = () => useStatusOf((snapshot) => snapshot.status);
/** False while the manager does not answer. */
export const useReachable = () => useStatusOf((snapshot) => snapshot.reachable);
/** Fetches the status right away, e.g. after an action changed it. */
export const useRefreshStatus = () => useStatusStore().poll;

/**
 * Starts a server operation that runs on in the background, such as a restore. Once the server is
 * idle again, its outcome shows as a toast and `done` runs.
 */
export function useServerOperation(done: () => void) {
  const outcome = useStatusOf(({ status }) => status && { busy: status.busy, lastError: status.lastError });
  const refresh = useRefreshStatus();
  const notify = useNotify();
  const { run, pending } = useAction();
  /** The success message of the operation that runs */
  const [running, setRunning] = useState<string>();
  const doneRef = useRef(done);
  doneRef.current = done;

  useEffect(() => {
    if (!running || !outcome || outcome.busy) return;
    setRunning(undefined);
    notify(outcome.lastError ?? running, outcome.lastError ? 'error' : 'ok');
    doneRef.current();
  }, [running, outcome, notify]);

  const start = async (action: () => Promise<unknown>, success: string) => {
    if (!(await run(action))) return;
    // The operation has started once the request returns; the next status shows it busy or done.
    await refresh();
    setRunning(success);
  };

  return { start, running: pending || running !== undefined };
}

// --- Shared config -----------------------------------------------------------

interface SharedConfig {
  config: ConfigState | undefined;
  error: string | undefined;
  reload: () => Promise<void>;
  /** Saves on top of the config held here; a save refused as outdated reloads it and fails */
  saveInstance: (instance: InstanceConfig) => Promise<void>;
  saveContent: (content: ContentConfig) => Promise<void>;
}

const ConfigContext = createContext<SharedConfig | null>(null);

/** The config, loaded once for the whole UI and replaced by every save. Only for roles that may change the config. */
export function useConfig(): SharedConfig {
  const shared = useContext(ConfigContext);
  if (!shared) throw new Error('No config');
  return shared;
}

export function ConfigProvider({ children }: { children: ReactNode }) {
  const allowed = useCan('config');
  const { data: config, error, reload, setData } = useLoad(async () => (allowed ? api.config() : undefined));
  const latest = useRef(config);
  latest.current = config;

  const save = useCallback(
    async (send: (revisions: ConfigState['revisions']) => Promise<ConfigState>) => {
      if (!latest.current) throw new Error('The config is not loaded yet');
      try {
        setData(await send(latest.current.revisions));
      } catch (error) {
        if (!isStale(error)) throw error;
        await reload();
        throw new Error('Changed elsewhere in the meantime. Reloaded with your changes kept; check them and save again.');
      }
    },
    [reload, setData],
  );

  const value = useMemo<SharedConfig>(
    () => ({
      config,
      error,
      reload,
      saveInstance: (instance) => save((revisions) => api.saveInstance({ revision: revisions.instance, instance })),
      saveContent: (content) => save((revisions) => api.saveContent({ revision: revisions.content, content })),
    }),
    [config, error, reload, save],
  );

  return <ConfigContext.Provider value={value}>{children}</ConfigContext.Provider>;
}

// --- Live log --------------------------------------------------------------

/** A log entry with its time formatted once. */
export interface LogLine extends LogEntry {
  clock: string;
}

export type LogConnection = 'connecting' | 'open' | 'reconnecting';

const RECONNECT_MS = 3000;
const clockFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** Keeps the newest `limit` entries of each source, like the server does. */
function trimPerSource(entries: LogLine[], limit: number): LogLine[] {
  const kept: Record<string, number> = {};
  return entries.filter((_, index) => {
    const { source } = entries[entries.length - 1 - index]!;
    return (kept[source] = (kept[source] ?? 0) + 1) <= limit;
  });
}

/**
 * Subscribes to the log stream and reopens it when it breaks. Entries are applied once per frame
 * to keep bursts cheap. A lost session hands over to the login.
 */
export function useLogs(limit = 1500): { lines: LogLine[]; connection: LogConnection } {
  const [lines, setLines] = useState<LogLine[]>([]);
  const [connection, setConnection] = useState<LogConnection>('connecting');

  useEffect(() => {
    let source: EventSource | undefined;
    let buffer: LogLine[] = [];
    let frame = 0;
    let retry = 0;
    let closed = false;

    const flush = () => {
      frame = 0;
      const batch = buffer;
      buffer = [];
      setLines((previous) => trimPerSource([...previous, ...batch], limit));
    };

    const open = () => {
      source = new EventSource(api.liveLogUrl);
      // The server replays its history on every connect.
      source.onopen = () => {
        buffer = [];
        setLines([]);
        setConnection('open');
      };
      source.onmessage = (event) => {
        const entry = JSON.parse(event.data as string) as LogEntry;
        buffer.push({ ...entry, clock: clockFormat.format(new Date(entry.time)) });
        frame ||= requestAnimationFrame(flush);
      };
      source.onerror = () => {
        source?.close();
        setConnection('reconnecting');
        // The stream gives no status code; the session says whether it was the login that ended.
        void api
          .session()
          .then((session: Session) => {
            if (!session.user) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
          })
          .catch(() => {});
        if (!closed) retry = window.setTimeout(open, RECONNECT_MS);
      };
    };

    open();
    return () => {
      closed = true;
      source?.close();
      cancelAnimationFrame(frame);
      clearTimeout(retry);
    };
  }, [limit]);

  return { lines, connection };
}
