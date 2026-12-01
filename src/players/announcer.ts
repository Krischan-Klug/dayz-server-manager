import type { InstanceConfig } from '../config/schema.js';
import { fill, oneLine, type Placeholder } from '../shared/messages.js';

export interface AnnouncerOptions {
  /** Runs an RCon command; rejects while RCon is not connected */
  command: (command: string) => Promise<string>;
  settings: () => InstanceConfig;
  /** Players online now */
  players: () => number;
  /** When the planned restart is, null without one */
  nextRestart: () => Date | null;
}

const clock = (date: Date) => date.toTimeString().slice(0, 5);

/**
 * The only sender of in-game text. Every message gets the common placeholders filled in and is
 * cut to one line.
 */
export class Announcer {
  constructor(private readonly options: AnnouncerOptions) {}

  /** To everyone. `extra` fills placeholders of this message only, such as `{minutes}`. */
  broadcast(text: string, extra: Record<string, string> = {}): Promise<void> {
    return this.say(-1, text, extra);
  }

  /** To the player in one slot. */
  tell(slot: number, text: string, extra: Record<string, string> = {}): Promise<void> {
    return this.say(slot, text, extra);
  }

  private async say(target: number, text: string, extra: Record<string, string>): Promise<void> {
    const line = oneLine(fill(text, { ...this.values(), ...extra }));
    if (line) await this.options.command(`say ${target} ${line}`);
  }

  private values(): Record<Placeholder, string> {
    const { name, maxPlayers } = this.options.settings();
    const next = this.options.nextRestart();
    return { players: String(this.options.players()), maxPlayers: String(maxPlayers), serverName: name, nextRestart: next ? clock(next) : '-' };
  }
}
