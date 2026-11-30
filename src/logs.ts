import readline from 'node:readline';
import type { Readable } from 'node:stream';
import type { LogEntry, LogSource } from './shared/types.js';

type Listener = (entry: LogEntry) => void;

const ANSI_COLOR = /\x1b\[[0-9;]*m/g;
const MIN_SECRET_LENGTH = 4;

/**
 * In-memory log with live subscribers. Also mirrors to stdout for `docker logs`.
 * Each source has its own ring, so a chatty game server cannot push out manager events.
 */
export class LogBus {
  private readonly entries = new Map<LogSource, LogEntry[]>();
  private readonly listeners = new Set<Listener>();
  private secrets: () => string[] = () => [];
  private nextId = 1;

  constructor(private readonly capacityPerSource = 1500) {}

  /**
   * Where the values come from that must never appear in the log. Asked for every message, so a
   * changed secret is hidden at once. Values shorter than four characters are left alone.
   */
  redact(secrets: () => string[]): void {
    this.secrets = secrets;
  }

  push(source: LogSource, text: string): void {
    const ring = this.entries.get(source) ?? [];
    this.entries.set(source, ring);
    const secrets = this.secrets().filter((secret) => secret.length >= MIN_SECRET_LENGTH);

    for (const raw of text.replace(ANSI_COLOR, '').split(/\r?\n|\r/)) {
      if (!raw.trim()) continue;
      const line = secrets.reduce((acc, secret) => acc.replaceAll(secret, '***'), raw);
      const entry: LogEntry = { id: this.nextId++, time: new Date().toISOString(), source, text: line };
      ring.push(entry);
      if (ring.length > this.capacityPerSource) ring.shift();
      console.log(`[${source}] ${line}`);
      for (const listener of this.listeners) listener(entry);
    }
  }

  /** Forwards every line of a child process stream; `onLine` gets it without colour codes. */
  pipe(source: LogSource, stream: Readable, onLine?: (line: string) => void): void {
    readline.createInterface({ input: stream }).on('line', (raw) => {
      const line = raw.replace(ANSI_COLOR, '');
      this.push(source, line);
      onLine?.(line);
    });
  }

  /** All retained entries in chronological order. */
  history(): LogEntry[] {
    return [...this.entries.values()].flat().sort((a, b) => a.id - b.id);
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
