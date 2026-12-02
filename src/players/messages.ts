import type { InstanceConfig } from '../config/schema.js';
import { messageOf } from '../shared/format.js';
import type { Announcer } from './announcer.js';
import type { PlayerRef, PlayerTracker } from './tracker.js';

const TICK_MS = 15_000;

/** What the messages need to know of the server. */
export interface MessageServer {
  startedAt: string | null;
  /** Null while unknown (no RCon) */
  playersOnline: number | null;
}

interface ScheduledMessagesOptions {
  settings: () => InstanceConfig;
  server: () => MessageServer;
  /** When the planned restart is, null without one */
  nextRestart: () => Date | null;
  announcer: Pick<Announcer, 'broadcast' | 'tell'>;
  tracker: Pick<PlayerTracker, 'on'>;
  log: (text: string) => void;
  now?: () => Date;
}

/**
 * The messages of `instance.yaml`: the welcome to each player who joins, and the recurring ones,
 * every so many minutes counted from the server start. A recurring message whose time comes while
 * nobody is online, or while a restart is closer than its last warning, is skipped.
 */
export class ScheduledMessages {
  private readonly now: () => Date;
  private timer?: NodeJS.Timeout;
  private startedAt: string | null = null;
  /** Per recurring message, the number of intervals since the start that are done */
  private done = new Map<string, number>();

  constructor(private readonly options: ScheduledMessagesOptions) {
    this.now = options.now ?? (() => new Date());
    options.tracker.on('joined', (player) => void this.welcome(player));
  }

  start(): void {
    this.timer = setInterval(() => void this.tick().catch((error) => this.options.log(messageOf(error))), TICK_MS);
  }

  stop(): void {
    clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    const { startedAt, playersOnline } = this.options.server();
    if (startedAt !== this.startedAt) this.done.clear();
    this.startedAt = startedAt;
    if (!startedAt) return;

    const settings = this.options.settings();
    const now = this.now();
    const elapsed = now.getTime() - Date.parse(startedAt);
    const quiet = !playersOnline || this.restartClose(now, settings.restart.warnMinutes);
    const due: string[] = [];
    // Only the messages of the current settings are kept; disabled ones start counting again once enabled.
    const next = new Map<string, number>();
    settings.messages.recurring.forEach(({ text, everyMinutes, enabled }, index) => {
      if (!enabled) return;
      const key = `${index}:${everyMinutes}:${text}`;
      const intervals = Math.floor(elapsed / (everyMinutes * 60_000));
      const done = this.done.get(key);
      next.set(key, intervals);
      if (done !== undefined && intervals > done && !quiet) due.push(text);
    });
    this.done = next;
    for (const text of due) await this.options.announcer.broadcast(text).catch((error) => this.options.log(`Message not sent: ${messageOf(error)}`));
  }

  /** The restart is closer than its last warning. */
  private restartClose(now: Date, warnMinutes: number[]): boolean {
    const next = this.options.nextRestart();
    return next !== null && warnMinutes.length > 0 && next.getTime() - now.getTime() <= Math.min(...warnMinutes) * 60_000;
  }

  /** Sent to the player alone; `{name}` is the player's name. */
  private async welcome({ slot, name }: PlayerRef): Promise<void> {
    try {
      const { welcome } = this.options.settings().messages;
      if (welcome.trim()) await this.options.announcer.tell(slot, welcome, { name });
    } catch (error) {
      this.options.log(`Welcome message not sent: ${messageOf(error)}`);
    }
  }
}
