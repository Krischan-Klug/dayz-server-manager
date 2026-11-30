import fs from 'node:fs';
import path from 'node:path';
import type { EventType, ServerEvent } from './shared/types.js';

const CAPACITY = 500;

/** Records an event: one sentence for the event history and the manager log alike. */
export type RecordEvent = (type: EventType, text: string) => void;

type Listener = (event: ServerEvent) => void;

/**
 * Append-only history of what happened to the server, kept as JSON lines and capped to the
 * newest entries. Every event is also a manager log line with the same text.
 */
export class EventLog {
  private readonly entries: ServerEvent[];
  private readonly listeners = new Set<Listener>();

  constructor(
    private readonly file: string,
    private readonly log: (text: string) => void,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.entries = fs.existsSync(file)
      ? fs
          .readFileSync(file, 'utf8')
          .split('\n')
          .flatMap((line) => {
            try {
              return line.trim() ? [JSON.parse(line) as ServerEvent] : [];
            } catch {
              return [];
            }
          })
          .slice(-CAPACITY)
      : [];
  }

  readonly record: RecordEvent = (type, text) => {
    const event: ServerEvent = { at: this.now().toISOString(), type, text };
    this.log(text);
    this.entries.push(event);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    if (this.entries.length > CAPACITY) {
      this.entries.shift();
      fs.writeFileSync(this.file, this.entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''));
    } else {
      fs.appendFileSync(this.file, `${JSON.stringify(event)}\n`);
    }
    for (const listener of this.listeners) listener(event);
  };

  /** Newest first. */
  list(limit: number): ServerEvent[] {
    return this.entries.slice(-limit).reverse();
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
