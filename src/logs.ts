import type { LogEntry, LogSource } from './shared/types.js';

type Listener = (entry: LogEntry) => void;

const ANSI_COLOR = /\x1b\[[0-9;]*m/g;
const MIN_SECRET_LENGTH = 4;

/**
 * In-memory log with live subscribers. Also mirrors to stdout for `docker logs`, except the game's
 * own output: the runner prints that to the server container's log, so it is not there twice.
 * Each source has its own ring, so a chatty game server cannot push out manager events.
 */
export class LogBus {
  private readonly entries = new Map<LogSource, LogEntry[]>();
  private readonly listeners = new Set<Listener>();
  private secrets: () => string[] = () => [];
  private nextId = 1;

  /** `print` mirrors a line to the container log; tests pass a silent one. */
  constructor(
    private readonly capacityPerSource = 1500,
    private readonly print: (line: string) => void = console.log,
  ) {}

  /**
   * Where the values come from that must never appear in the log. Asked for every message, so a
   * changed secret is hidden at once. Values shorter than four characters are left alone.
   */
  redact(secrets: () => string[]): void {
    this.secrets = secrets;
  }

  /** Adds the lines of `text`. `time` is when they were written, by default now. */
  push(source: LogSource, text: string, time = new Date().toISOString()): void {
    const ring = this.entries.get(source) ?? [];
    this.entries.set(source, ring);
    const secrets = this.secrets().filter((secret) => secret.length >= MIN_SECRET_LENGTH);

    for (const raw of text.replace(ANSI_COLOR, '').split(/\r?\n|\r/)) {
      if (!raw.trim()) continue;
      const line = secrets.reduce((acc, secret) => acc.replaceAll(secret, '***'), raw);
      const entry: LogEntry = { id: this.nextId++, time, source, text: line };
      ring.push(entry);
      if (ring.length > this.capacityPerSource) ring.shift();
      if (source !== 'server') this.print(`[${source}] ${line}`);
      for (const listener of this.listeners) listener(entry);
    }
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
