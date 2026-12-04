// The live log of the Console page: the stream of manager, server and SteamCMD output.
import { useEffect, useState } from 'react';
import type { LogEntry, Session } from '../../../../src/shared/types';
import { api, UNAUTHORIZED_EVENT } from '../../api';

/** A log entry with its time formatted once. */
export interface LogLine extends LogEntry {
  clock: string;
}

type LogConnection = 'connecting' | 'open' | 'reconnecting';

const RECONNECT_MS = 3000;
// To the second and in the browser's locale, unlike the shared `clock` of restart times in messages.
const clockFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** Keeps the newest `limit` entries of each source, like the server does. Exported for its test. */
export function trimPerSource(entries: LogLine[], limit: number): LogLine[] {
  // Counted from the newest entry back, so each source keeps its newest ones.
  const seen = new Map<string, number>();
  const keep = new Array<boolean>(entries.length);
  for (let index = entries.length - 1; index >= 0; index--) {
    const { source } = entries[index]!;
    const count = (seen.get(source) ?? 0) + 1;
    seen.set(source, count);
    keep[index] = count <= limit;
  }
  return entries.filter((_, index) => keep[index]);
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
      // The server replays the lines it retains on every connect.
      source.onopen = () => {
        buffer = [];
        setLines([]);
        setConnection('open');
      };
      source.onmessage = (event) => {
        const entry = JSON.parse(event.data as string) as LogEntry;
        buffer.push({ ...entry, clock: clockFormat.format(new Date(entry.at)) });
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
