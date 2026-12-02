import fs from 'node:fs';
import path from 'node:path';
import { actor } from './actor.js';
import { messageOf } from './errors.js';
import { EVENT_INFO, type EventGroup } from './shared/hooks.js';
import { EVENT_HISTORY, EVENT_TYPES, type EventData, type EventType, type ServerEvent } from './shared/types.js';

/**
 * Records an event: one sentence for the event history and the manager log alike. `data` goes to
 * the listeners; of it, the history keeps only `report`, the crash report of a crash. An event of
 * work a user started names that user as `by`, in the history and in `data`. Never throws.
 */
export type RecordEvent = (type: EventType, text: string, data?: EventData) => void;

type Listener = (event: ServerEvent, data: EventData) => void;

/**
 * Append-only history of what happened to the server, kept as JSON lines and capped to the
 * newest entries. Every event is also a manager log line with the same text.
 *
 * Recording never throws: it runs in the middle of crash recovery and failed operations, where a
 * full disk must not replace the real error or stop a restart. The history then lives on in
 * memory and the listeners still hear every event; the write failure is logged once.
 */
export class EventLog {
  private readonly entries: ServerEvent[];
  private readonly listeners = new Set<Listener>();
  /** Whether the last write failed, so a lasting failure is logged only once */
  private failing = false;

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
              const event = JSON.parse(line) as ServerEvent;
              // A line this version cannot show, such as an event type of another version, is left out.
              return EVENT_TYPES.includes(event.type) ? [event] : [];
            } catch {
              return [];
            }
          })
          .slice(-EVENT_HISTORY)
      : [];
  }

  readonly record: RecordEvent = (type, text, fields = {}) => {
    const by = actor();
    const { report } = fields;
    const event: ServerEvent = { at: this.now().toISOString(), type, text, ...(by && { by }), ...(typeof report === 'string' && { report }) };
    const data = by ? { ...fields, by } : fields;
    this.log(text);
    this.entries.push(event);
    const trimmed = this.entries.length > EVENT_HISTORY;
    if (trimmed) this.entries.shift();
    this.write(event, trimmed);
    for (const listener of this.listeners) {
      try {
        listener(event, data);
      } catch (error) {
        this.log(`Event listener failed: ${messageOf(error)}`);
      }
    }
  };

  /** Newest first; with a group, the newest of that group. */
  list(limit: number, group?: EventGroup): ServerEvent[] {
    const entries = group ? this.entries.filter((event) => EVENT_INFO[event.type].group === group) : this.entries;
    return entries.slice(-limit).reverse();
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Appends the event, or rewrites the file once the oldest entry has been dropped. */
  private write(event: ServerEvent, rewrite: boolean): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      // After a failed write the file misses events: write it whole again.
      if (rewrite || this.failing) fs.writeFileSync(this.file, this.entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''));
      else fs.appendFileSync(this.file, `${JSON.stringify(event)}\n`);
      this.failing = false;
    } catch (error) {
      if (!this.failing) this.log(`Event history could not be written, keeping it in memory: ${messageOf(error)}`);
      this.failing = true;
    }
  }
}
