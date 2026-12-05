// The server status, polled once for the whole UI, and the operations that wait for it.
import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { names, plural } from '../../src/shared/format';
import type { Status } from '../../src/shared/types';
import { api, ApiError } from './api';
import { everyWhileVisible, useAction, useNotify } from './async';

const POLL_MS = 2000;

interface StatusSnapshot {
  status: Status | undefined;
  /** The last status request succeeded; a request that hangs fails after the timeout of `api.status` */
  reachable: boolean;
}

/** The server status, polled once for the whole UI. Components subscribe to the part they show. */
export class StatusStore {
  private snapshot: StatusSnapshot = { status: undefined, reachable: true };
  private readonly listeners = new Set<() => void>();
  /** The request on its way, and the one queued after it */
  private request: Promise<void> | undefined;
  private next: Promise<void> | undefined;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  readonly get = () => this.snapshot;

  /**
   * Fetches the status now and resolves once it is in. A request already on its way may predate
   * the caller's change, so one more follows it.
   */
  readonly poll = (): Promise<void> => {
    if (!this.request) return this.fetch();
    this.next ??= this.request.then(() => {
      this.next = undefined;
      return this.fetch();
    });
    return this.next;
  };

  /** Polls while the page is visible, until the returned function is called. */
  start(): () => void {
    void this.poll();
    return everyWhileVisible(() => {
      if (!this.request) void this.fetch();
    }, POLL_MS);
  }

  /** One status request; it never rejects. */
  private fetch(): Promise<void> {
    this.request = (async () => {
      try {
        const status = await api.status();
        // An unchanged status keeps its identity, so nothing re-renders for it.
        const same = JSON.stringify(status) === JSON.stringify(this.snapshot.status);
        this.set({ status: same ? this.snapshot.status : status, reachable: true });
      } catch (error) {
        // A lost session is not a lost manager; the login takes over.
        if (!(error instanceof ApiError && error.status === 401)) this.set({ reachable: false });
      }
    })().finally(() => {
      this.request = undefined;
    });
    return this.request;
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

/** The game runs or is on its way up. */
export const isUp = (status: Status) => status.state === 'running' || status.state === 'starting';

/** The whole server status; re-renders on every change of it. */
export const useStatus = () => useStatusOf((snapshot) => snapshot.status);
/** False while the manager does not answer. */
export const useReachable = () => useStatusOf((snapshot) => snapshot.reachable);
/** Fetches the status right away, e.g. after an action changed it. */
export const useRefreshStatus = () => useStatusStore().poll;

/** "2 players online: Anna, Ben." for a confirmation of an action that stops the server, or undefined when nobody is. */
export function playersOnline(players: string[]): string | undefined {
  if (players.length === 0) return undefined;
  return `${plural(players.length, 'player')} online: ${names(players)}.`;
}

/** `playersOnline` for the current server; every confirmation of an action that stops the server shows it. */
export const usePlayersOnline = () => useStatusOf(({ status }) => playersOnline(status?.players.map((player) => player.name) ?? []));

/** The message of a confirmation that stops the server: what happens, then who is online (`usePlayersOnline`). */
export function StopNotice({ online, children }: { online: string | undefined; children: ReactNode }) {
  return (
    <>
      <p>{children}</p>
      {online && <p className="warn-text">{online}</p>}
    </>
  );
}

/**
 * The actions of a page that runs server operations, such as a restore: `start` begins one that
 * runs on in the background; once the server is idle again, its outcome shows as a toast and
 * `done` runs. `run` is for the page's other actions, which wait like the operations do.
 */
export function useServerOperation(done: () => void) {
  const server = useStatusOf(({ status }) => status && { busy: status.busy, lastError: status.lastError, up: isUp(status) });
  const refresh = useRefreshStatus();
  const notify = useNotify();
  const { run, pending } = useAction();
  /** The success message of the operation that runs */
  const [running, setRunning] = useState<string>();
  const doneRef = useRef(done);
  doneRef.current = done;

  useEffect(() => {
    if (!running || !server || server.busy) return;
    setRunning(undefined);
    notify(server.lastError ?? running, server.lastError ? 'error' : 'ok');
    doneRef.current();
  }, [running, server, notify]);

  /** Follows an operation a request of the page's own has begun, such as a dialog's: its outcome shows once the server is idle. */
  const follow = async (success: string) => {
    // The operation has started once the request returns; the next status shows it busy or done.
    await refresh();
    setRunning(success);
  };

  const start = async (action: () => Promise<unknown>, success: string) => {
    if (await run(action)) await follow(success);
  };

  return {
    run,
    start,
    follow,
    /** An action or operation of the page runs, or the server is busy with another: everything waits */
    locked: pending || running !== undefined || (server?.busy ?? false),
    /** The game runs or is on its way up, so an operation stops it first */
    up: server?.up ?? false,
  };
}
