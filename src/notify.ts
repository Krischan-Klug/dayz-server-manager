import type { InstanceConfig } from './config/schema.js';
import { messageOf } from './errors.js';
import type { ServerEvent } from './shared/types.js';
import type { Fetch } from './steam/workshop.js';

export interface NotifierOptions {
  settings: () => InstanceConfig;
  log: (text: string) => void;
  fetch?: Fetch;
}

/** Posts recorded events of the enabled types to a Discord webhook. Never throws. */
export class DiscordNotifier {
  private readonly fetchFn: Fetch;

  constructor(private readonly options: NotifierOptions) {
    this.fetchFn = options.fetch ?? ((url, init) => fetch(url, init));
  }

  /** Sends the event when its type is enabled. */
  notify(event: ServerEvent): Promise<void> {
    let settings: InstanceConfig;
    try {
      settings = this.options.settings();
    } catch {
      return Promise.resolve();
    }
    const { discordWebhook, events } = settings.notifications;
    if (!discordWebhook || !events.includes(event.type)) return Promise.resolve();
    return this.post(discordWebhook, `${settings.name}: ${event.text}`).catch((error) =>
      this.options.log(`Discord notification failed: ${messageOf(error)}`),
    );
  }

  /** Sends a test message; rejects with the reason when that fails. */
  test(): Promise<void> {
    const { name, notifications } = this.options.settings();
    if (!notifications.discordWebhook) return Promise.reject(new Error('No Discord webhook is set'));
    return this.post(notifications.discordWebhook, `${name}: Test notification from the DayZ manager`);
  }

  private async post(url: string, content: string): Promise<void> {
    const response = await this.fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content }),
    }).catch((error) => {
      throw new Error(`Discord is not reachable: ${messageOf(error)}`);
    });
    if (!response.ok) throw new Error(`Discord answered with HTTP ${response.status}`);
  }
}
