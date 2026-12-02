import { actor } from './actor.js';
import { JsonLinesFile } from './jsonlines.js';
import { EVENT_HISTORY, EVENT_INFO, EVENT_TYPES, type EventGroup, type EventType } from './shared/events.js';
import { messageOf } from './shared/format.js';
import { type EventData, type ServerEvent } from './shared/types.js';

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
  private readonly store: JsonLinesFile<ServerEvent>;

  constructor(
    file: string,
    private readonly log: (text: string) => void,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.store = new JsonLinesFile(file, (message) => log(`Event history could not be written, keeping it in memory: ${message}`));
    // A line this version cannot show, such as an event type of another version, is left out.
    this.entries = this.store
      .read((value) => (EVENT_TYPES.includes((value as ServerEvent).type) ? (value as ServerEvent) : null))
      .slice(-EVENT_HISTORY);
  }

  readonly record: RecordEvent = (type, text, fields = {}) => {
    const by = actor();
    const { report } = fields;
    const event: ServerEvent = { at: this.now().toISOString(), type, text, ...(by && { by }), ...(typeof report === 'string' && { report }) };
    const data = by ? { ...fields, by } : fields;
    this.log(text);
    this.entries.push(event);
    if (this.entries.length > EVENT_HISTORY) this.entries.shift();
    this.store.append(event, this.entries);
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
}
