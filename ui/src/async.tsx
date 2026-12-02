// Loading data and running actions from the pages, with toasts for their outcome.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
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

/**
 * Loads data once, again every `intervalMs` while the page is visible when given, and again
 * whenever `key` changes. The previous data stays in place while a reload runs.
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
    return intervalMs ? everyWhileVisible(() => void reload(), intervalMs) : undefined;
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
