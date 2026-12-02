// The sentences the history keeps for changes made through the API. Never a value: no setting,
// no password, no URL, only what kind of thing changed.
import { isDeepStrictEqual } from 'node:util';
import { listChange } from '../packages.js';
import type { ContentConfig, InstanceConfig, ModRef } from '../shared/types.js';

/** Names listed in one sentence before "and N more" */
const MAX_NAMES = 5;
/** Characters of an RCon command the history keeps */
const MAX_COMMAND = 100;
/** An IPv4 address, e.g. in a ban typed by hand: the history keeps none */
const IP_ADDRESS = /\b\d{1,3}(?:\.\d{1,3}){3}\b/g;

/** The instance settings in the words of the UI. */
const INSTANCE_SETTINGS: Record<keyof InstanceConfig, string> = {
  name: 'server name',
  maxPlayers: 'max players',
  password: 'join password',
  autoStart: 'auto-start',
  // One list behind the switches of several cards, so the sentence names those cards.
  launchArgs: 'launch options (logging, recovery, FPS limit)',
  keepLogs: 'kept logs',
  restart: 'restarts',
  updates: 'updates',
  messages: 'messages',
  backup: 'backups',
};

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** "a, b and 3 more" */
export function names(list: string[]): string {
  const shown = list.slice(0, MAX_NAMES).join(', ');
  return list.length > MAX_NAMES ? `${shown} and ${list.length - MAX_NAMES} more` : shown;
}

/** ": 2 added, 1 removed" by ID, empty when the same IDs are in both. */
export function counted(before: string[], after: string[]): string {
  const [old, now] = [new Set(before), new Set(after)];
  const added = [...now].filter((id) => !old.has(id)).length;
  const removed = [...old].filter((id) => !now.has(id)).length;
  const parts = [added > 0 && `${added} added`, removed > 0 && `${removed} removed`].filter(Boolean);
  return parts.length > 0 ? `: ${parts.join(', ')}` : '';
}

/** "Server settings changed: restarts, join password", null when nothing changed. */
export function instanceChange(before: InstanceConfig, after: InstanceConfig): string | null {
  const keys = (Object.keys(INSTANCE_SETTINGS) as (keyof InstanceConfig)[]).filter((key) => !isDeepStrictEqual(before[key], after[key]));
  return keys.length > 0 ? `Server settings changed: ${keys.map((key) => INSTANCE_SETTINGS[key]).join(', ')}` : null;
}

function modChanges(kind: 'mod' | 'server mod', before: ModRef[], after: ModRef[]): string[] {
  const { added, removed, reordered } = listChange(before, after);
  const parts = [
    added.length > 0 && `${kind}s added: ${names(added.map((mod) => mod.title))}`,
    removed.length > 0 && `${kind}s removed: ${names(removed.map((mod) => mod.title))}`,
    reordered && `${kind} order changed`,
  ].filter((part) => part !== false);
  // Same mods in the same order, but a title or its requirements were refreshed.
  return parts.length === 0 && !isDeepStrictEqual(before, after) ? [`${kind} details changed`] : parts;
}

/** "Mods added: CF, Dabs Framework; mission set to x", null when nothing changed. */
export function contentChange(before: ContentConfig, after: ContentConfig): string | null {
  const parts = [
    ...modChanges('mod', before.mods, after.mods),
    ...modChanges('server mod', before.serverMods, after.serverMods),
    ...(before.mission === after.mission ? [] : [`mission set to ${after.mission}`]),
    ...(isDeepStrictEqual(before.settings, after.settings) ? [] : ['game settings changed']),
  ];
  return parts.length > 0 ? capitalized(parts.join('; ')) : null;
}

/** An RCon command for the history: on one line and cut short, without IP addresses and without the arguments of a login or a password. */
export function rconText(command: string): string {
  const line = command.replace(/\s+/g, ' ').trim().replace(IP_ADDRESS, '<address>');
  const word = line.split(' ')[0]!;
  if (word.toLowerCase() === '#login' || /password/i.test(line)) {
    return `RCon command: ${word}${word === line ? '' : ' (arguments hidden)'}`;
  }
  return `RCon command: ${line.length > MAX_COMMAND ? `${line.slice(0, MAX_COMMAND - 1)}…` : line}`;
}
