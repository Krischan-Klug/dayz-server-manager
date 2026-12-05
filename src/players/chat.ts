import { Readable } from 'node:stream';
import { HttpError } from '../errors.js';
import type { LogFiles } from '../logfiles.js';
import { expansionChat } from '../modules/expansion/chat.js';
import type { ModuleId } from '../shared/modules.js';
import type { ChatLog, ChatMessage, ChatRun, LogFile } from '../shared/types.js';

/** A chat message as a line of the admin log has it. */
export interface ChatLine {
  channel?: string;
  name: string;
  text: string;
}

/** A module's chat line: from the part of an admin log line after its time, else null. */
type ChatFormat = (entry: string) => ChatLine | null;

/** The chat lines modules write into the admin log; each is read only while its module is active. */
const MODULE_FORMATS: { [M in ModuleId]?: ChatFormat } = { expansion: expansionChat };

/** A run's chat lists at most this many messages, the newest; the download has all. */
export const CHAT_LIMIT = 5000;
/** The game's own chat line: `Chat("Name"(id=…)): text` */
const GAME_LINE = /^Chat\("(.+?)"\(id=[^)]*\)\): (.*)$/;
/** The channel of the game's own chat in a module's line for the same message */
const DIRECT = 'Direct';
/** The first line of an admin log: `AdminLog started on 2026-12-05 at 13:53:42` */
const STARTED = /^AdminLog started on (\d{4}-\d{2}-\d{2}) at (\d{2}:\d{2}:\d{2})/;
/** The first line is found within this many */
const HEADER_LINES = 10;
/** Every entry: `13:53:42 | …` */
const ENTRY = /^(\d{1,2}):(\d{2}):(\d{2}) \| (.*)$/;
/** A time this far before the previous one is on the next day */
const NEXT_DAY_SECONDS = 12 * 3600;
/** A line longer than this is skipped */
const MAX_LINE_BYTES = 64 * 1024;

/**
 * The lines of a file, without their line break. `read.bytes` counts the bytes of the lines handed
 * out with their breaks; with `partial`, a last line without a break is handed out too (and not
 * counted), else it is left for a later read. The input is closed when the reading ends.
 */
async function* splitLines(input: Readable, read: { bytes: number }, partial: boolean): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  try {
    for await (const chunk of input as AsyncIterable<Buffer>) {
      const data = rest.length > 0 ? Buffer.concat([rest, chunk]) : chunk;
      let start = 0;
      for (let end = data.indexOf(0x0a); end >= 0; end = data.indexOf(0x0a, start)) {
        // A line break is never part of a multi-byte character, so each line decodes on its own.
        yield data.toString('utf8', start, end).replace(/\r$/, '');
        start = end + 1;
      }
      read.bytes += start;
      rest = data.subarray(start);
      if (rest.length > MAX_LINE_BYTES) {
        read.bytes += rest.length;
        rest = Buffer.alloc(0);
      }
    }
    if (partial && rest.length > 0) yield rest.toString('utf8').replace(/\r$/, '');
  } finally {
    input.destroy();
  }
}

/** Whether `a` and `b` are the game's line and a module's Direct line for one message. */
function twins(a: ChatMessage, b: ChatMessage): boolean {
  const [game, module] = a.module ? [b, a] : [a, b];
  return !game.module && !!module.module && module.channel === DIRECT && a.name === b.name && a.text === b.text;
}

/**
 * Reads chat messages from the lines of an admin log, one at a time, and hands them to `emit`
 * oldest first. The game's own line and a module's Direct line for the same message in the same
 * second are one message, the module's. Player IDs are left out.
 */
export class ChatParser {
  private readonly formats: [ModuleId, ChatFormat][];
  /** The day the log started, `YYYY-MM-DD`; null until its first line */
  private date: string | null = null;
  /** Days since then */
  private days = 0;
  /** The time of the last message, in seconds of its day */
  private last = -1;
  /** The messages of the last second, held back until it is over, so twins become one */
  private held: ChatMessage[] = [];

  constructor(
    modules: readonly ModuleId[],
    private readonly emit: (message: ChatMessage) => void,
  ) {
    this.formats = modules.flatMap((module) => {
      const format = MODULE_FORMATS[module];
      return format ? [[module, format] as [ModuleId, ChatFormat]] : [];
    });
  }

  /** Reads one line. */
  line(line: string): void {
    const started = STARTED.exec(line);
    if (started) {
      this.flush();
      this.date = started[1]!;
      this.days = 0;
      this.last = -1;
      return;
    }
    const entry = ENTRY.exec(line);
    const found = entry && this.parse(entry[4]!);
    if (!entry || !found || !found.name || !found.text) return;

    const seconds = Number(entry[1]) * 3600 + Number(entry[2]) * 60 + Number(entry[3]);
    if (seconds < this.last - NEXT_DAY_SECONDS) this.days++;
    this.last = seconds;
    const at = this.at(seconds);
    const { channel, module, name, text } = found;
    const message: ChatMessage = { at, ...(channel && { channel }), ...(module && { module }), name, text };

    if (this.held[0] && this.held[0].at !== at) this.flush();
    const twin = this.held.findIndex((other) => twins(other, message));
    if (twin < 0) this.held.push(message);
    else if (message.module) this.held[twin] = message;
  }

  /** Hands out the messages held back; at the end of the log. */
  flush(): void {
    this.held.splice(0).forEach(this.emit);
  }

  /** The messages held back, not yet handed out. */
  get waiting(): readonly ChatMessage[] {
    return this.held;
  }

  private parse(entry: string): (ChatLine & { module?: ModuleId }) | null {
    const game = GAME_LINE.exec(entry);
    if (game) return { name: game[1]!, text: game[2]! };
    for (const [module, format] of this.formats) {
      const line = format(entry);
      if (line) return { ...line, module };
    }
    return null;
  }

  private at(seconds: number): string {
    const time = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map((part) => String(part).padStart(2, '0')).join(':');
    if (this.date === null) return time;
    const [year, month, day] = this.date.split('-').map(Number);
    return `${new Date(Date.UTC(year!, month! - 1, day! + this.days)).toISOString().slice(0, 10)}T${time}`;
  }
}

/** A message as a line of text: `HH:MM:SS [Channel] Name: text`. */
export const chatLine = ({ at, channel, name, text }: ChatMessage) => `${at.slice(-8)}${channel ? ` [${channel}]` : ''} ${name}: ${text}`;

/** The chat as text, a line per message and one in front of each day: `--- 2026-12-05 ---`. */
async function* chatText(lines: AsyncIterable<string>, modules: readonly ModuleId[]): AsyncGenerator<string> {
  const ready: ChatMessage[] = [];
  const parser = new ChatParser(modules, (message) => ready.push(message));
  let day: string | undefined;
  function* render() {
    for (const message of ready.splice(0)) {
      const date = message.at.length > 8 ? message.at.slice(0, 10) : undefined;
      if (date && date !== day) yield `--- ${(day = date)} ---\n`;
      yield `${chatLine(message)}\n`;
    }
  }
  for await (const line of lines) {
    parser.line(line);
    yield* render();
  }
  parser.flush();
  yield* render();
}

/** The chat of the run read last, kept to read on from where it ended. */
interface Followed {
  name: string;
  /** The modules it was read with */
  modules: string;
  /** Bytes of whole lines read */
  offset: number;
  parser: ChatParser;
  /** The newest messages handed out, at least `CHAT_LIMIT` of them */
  messages: ChatMessage[];
  /** All messages handed out */
  total: number;
}

/**
 * The chat of each run of the game, read from its admin log: the game's own chat lines and those of
 * the active modules. The run read last is kept, so polling the running one reads only what came
 * since; requests are read one after the other. One of the two readers of game logs, with the kills
 * (`adminlog.ts`).
 */
export class ChatLogs {
  private followed: Followed | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly logFiles: LogFiles,
    /** The active modules, see `src/shared/modules.ts` */
    private readonly modules: () => ModuleId[],
  ) {}

  /** The admin logs, the newest first. */
  async runs(): Promise<ChatRun[]> {
    const files = this.logFiles.list().filter((file) => file.kind === 'adm');
    return Promise.all(files.map(async ({ name, current }) => ({ name, started: await this.started(name), current })));
  }

  /** The newest `CHAT_LIMIT` messages of a run. */
  messages(name: string): Promise<ChatLog> {
    const result = this.queue.then(() => this.readOn(this.fileOf(name)));
    this.queue = result.catch(() => {});
    return result;
  }

  /** The whole chat of a run as text, see `chatText`. */
  async text(name: string): Promise<Readable> {
    this.fileOf(name);
    const lines = splitLines(await this.logFiles.stream(name), { bytes: 0 }, true);
    return Readable.from(chatText(lines, this.modules()));
  }

  private async readOn(file: LogFile): Promise<ChatLog> {
    const modules = this.modules();
    let followed = this.followed;
    // Another run, other modules, or a file that was replaced: read from the start.
    if (!followed || followed.name !== file.name || followed.modules !== modules.join() || file.size < followed.offset) {
      const fresh: Followed = { name: file.name, modules: modules.join(), offset: 0, parser: new ChatParser(modules, (message) => keep(fresh, message)), messages: [], total: 0 };
      followed = fresh;
    }
    this.followed = null;
    if (file.size > followed.offset) {
      const read = { bytes: 0 };
      for await (const line of splitLines(await this.logFiles.stream(file.name, followed.offset), read, false)) followed.parser.line(line);
      followed.offset += read.bytes;
    }
    // Kept only once read through, so a failed read starts over.
    this.followed = followed;
    const waiting = followed.parser.waiting;
    return { messages: [...followed.messages, ...waiting].slice(-CHAT_LIMIT), truncated: followed.total + waiting.length > CHAT_LIMIT };
  }

  /** The run's start from the first line of its admin log. */
  private async started(name: string): Promise<string | null> {
    let count = 0;
    for await (const line of splitLines(await this.logFiles.stream(name), { bytes: 0 }, true)) {
      const match = STARTED.exec(line);
      if (match) return `${match[1]}T${match[2]}`;
      if (++count === HEADER_LINES) break;
    }
    return null;
  }

  /** An admin log by its name alone, only while it is listed. */
  private fileOf(name: string): LogFile {
    const file = this.logFiles.list().find((candidate) => candidate.kind === 'adm' && candidate.name === name);
    if (!file) throw new HttpError(404, 'Admin log not found');
    return file;
  }
}

/** Adds a message, dropping the oldest beyond twice the limit. */
function keep(followed: Followed, message: ChatMessage): void {
  followed.messages.push(message);
  followed.total++;
  if (followed.messages.length > 2 * CHAT_LIMIT) followed.messages.splice(0, followed.messages.length - CHAT_LIMIT);
}
