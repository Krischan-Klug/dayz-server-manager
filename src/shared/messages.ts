// In-game message text, shared so the UI previews exactly what players will read.

/** Placeholders every in-game message can use. */
export const PLACEHOLDERS = ['players', 'maxPlayers', 'serverName', 'nextRestart'] as const;
export type Placeholder = (typeof PLACEHOLDERS)[number];

/** In-game messages are cut to this many characters. */
export const MAX_MESSAGE = 200;

/** Replaces `{key}` with its value in one pass; unknown placeholders stay as written. */
export const fill = (template: string, values: Partial<Record<string, string>>) =>
  template.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match);

/** The text as one line of at most `MAX_MESSAGE` characters. */
export const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, MAX_MESSAGE);
