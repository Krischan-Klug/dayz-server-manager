// Loading data and running actions from the pages, with toasts for their outcome.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { messageOf } from '../../src/shared/format';

/**
 * Calls `refresh` every `intervalMs` while the page is visible, and at once when it becomes visible
 * again, until the returned function is called. A hidden tab asks the manager nothing.
 */
export function everyWhileVisible(refresh: () => void, intervalMs: number): () => void {
  const onTick = () => {
    if (!document.hidden) refresh();
  };
  const timer = setInterval(onTick, intervalMs);
  document.addEventListener('visibilitychange', onTick);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onTick);
  };
}

interface LoadOptions {
  /** Loads again this often, in milliseconds, while the page is visible */
  every?: number;
  /** Loads again whenever this changes, e.g. the range or the search the data is for */
  key?: unknown;
}

/** What `useLoad` returns; `Loaded` renders it. */
export interface Load<T> {
  /** The last data loaded; it stays in place while a reload runs */
  data: T | undefined;
  /** Why the last load failed, until the next one succeeds */
  error: string | undefined;
  /** No answer yet for the current `key`: the data, if any, is of an earlier one */
  loading: boolean;
  reload: () => Promise<void>;
  /** Replaces the data, e.g. with what a save answered */
  setData: Dispatch<SetStateAction<T | undefined>>;
}

/** Loads data once, and again as `every` and `key` say. */
export function useLoad<T>(load: () => Promise<T>, { every, key }: LoadOptions = {}): Load<T> {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  /** The key of the last request answered, boxed so that undefined is a key too */
  const [answered, setAnswered] = useState<{ key: unknown }>();
  const loadRef = useRef(load);
  loadRef.current = load;
  const keyRef = useRef(key);
  keyRef.current = key;
  const latest = useRef(0);

  const reload = useCallback(async () => {
    // A slow answer to an older request must not overwrite a newer one.
    const request = ++latest.current;
    const forKey = keyRef.current;
    try {
      const result = await loadRef.current();
      if (request !== latest.current) return;
      setData(result);
      setError(undefined);
    } catch (cause) {
      if (request !== latest.current) return;
      setError(messageOf(cause));
    }
    setAnswered((previous) => (previous && Object.is(previous.key, forKey) ? previous : { key: forKey }));
  }, []);

  useEffect(() => {
    void reload();
    return every ? everyWhileVisible(() => void reload(), every) : undefined;
  }, [reload, every, key]);

  return { data, error, loading: !answered || !Object.is(answered.key, key), reload, setData };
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

  // Both live regions stay mounted, so a screen reader announces the text that appears in them.
  return (
    <NotifyContext.Provider value={notify}>
      {children}
      <div role="status">{note?.kind === 'ok' && <div className="toast">{note.text}</div>}</div>
      <div role="alert">{note?.kind === 'error' && <div className="toast error">{note.text}</div>}</div>
    </NotifyContext.Provider>
  );
}

/**
 * Runs an async action with a pending flag and reports success as a toast. A failure is a toast
 * too, or with `inline` kept as `error` for the form to show next to its fields, until the next
 * run or `clearError`.
 */
export function useAction({ inline = false } = {}) {
  const notify = useNotify();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();

  const run = useCallback(
    async (action: () => Promise<unknown>, success?: string): Promise<boolean> => {
      setPending(true);
      setError(undefined);
      try {
        await action();
        if (success) notify(success);
        return true;
      } catch (cause) {
        if (inline) setError(messageOf(cause));
        else notify(messageOf(cause), 'error');
        return false;
      } finally {
        setPending(false);
      }
    },
    [notify, inline],
  );
  const clearError = useCallback(() => setError(undefined), []);

  return { run, pending, error, clearError };
}
