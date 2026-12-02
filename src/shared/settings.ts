// serverDZ.cfg entries as text. The server writes them into serverDZ.cfg, the UI edits them in
// exactly that form, so rendering and parsing live here, next to each other.

/** Value of a serverDZ.cfg entry. Arrays are written as `key[] = {...}`. */
export type CfgValue = string | number | string[];

/** Entries the manager writes itself, from the instance settings and the ports. */
const MANAGED_KEYS = ['hostname', 'password', 'passwordAdmin', 'maxPlayers', 'steamQueryPort'] as const;
export type ManagedKey = (typeof MANAGED_KEYS)[number];

/** The most players a DayZ server takes (`maxPlayers`). */
export const MAX_PLAYERS = 127;

export const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
const unquote = (text: string) => text.slice(1, -1).replaceAll('""', '"');

export function cfgLine(key: string, value: CfgValue): string {
  if (Array.isArray(value)) return `${key}[] = {${value.map(quote).join(', ')}};`;
  return `${key} = ${typeof value === 'number' ? value : quote(value)};`;
}

/** The entries as serverDZ.cfg lines. */
export function renderSettings(settings: Record<string, CfgValue>): string {
  return Object.entries(settings)
    .map(([key, value]) => cfgLine(key, value))
    .join('\n');
}

const sameKey = (key: string) => (other: string) => other.toLowerCase() === key.toLowerCase();

/** The value of an entry, its key matched in any case. */
export function settingValue(settings: Record<string, CfgValue>, key: string): CfgValue | undefined {
  const found = Object.keys(settings).find(sameKey(key));
  return found === undefined ? undefined : settings[found];
}

/**
 * The entries with one of them set, where it was and in its spelling, or at the end; without a
 * value it is removed. The other entries stay as they are.
 */
export function withSetting(settings: Record<string, CfgValue>, key: string, value: CfgValue | undefined): Record<string, CfgValue> {
  const found = Object.keys(settings).find(sameKey(key));
  if (found === undefined) return value === undefined ? settings : { ...settings, [key]: value };
  const entries = Object.entries(settings).flatMap(([other, old]): [string, CfgValue][] => {
    if (other !== found) return [[other, old]];
    return value === undefined ? [] : [[other, value]];
  });
  return Object.fromEntries(entries);
}

const STRING = '"(?:[^"]|"")*"';
const NUMBER = '-?\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?';
const SCALAR = new RegExp(`^([A-Za-z_]\\w*)\\s*=\\s*(${STRING}|${NUMBER})\\s*;$`, 'i');
const ARRAY = new RegExp(`^([A-Za-z_]\\w*)\\[\\]\\s*=\\s*\\{\\s*((?:${STRING}(?:\\s*,\\s*${STRING})*)?)\\s*\\};$`);
const MISSIONS = /^class\s+Missions\b/;
const MANAGED = new Set<string>(MANAGED_KEYS.map((key) => key.toLowerCase()));

/** Whether the manager writes this entry itself; serverDZ.cfg keys are matched in any case. */
export const isManagedKey = (key: string) => MANAGED.has(key.toLowerCase());

/**
 * Why these entries cannot go into serverDZ.cfg, null when they can: a key the manager writes
 * itself, a key given twice in different case, or a value with a line break, which would end the
 * entry. The settings editor refuses the same through `parseSettings`.
 */
export function settingsProblem(settings: Record<string, CfgValue>): string | null {
  const seen = new Set<string>();
  for (const [key, value] of Object.entries(settings)) {
    if (isManagedKey(key)) return `${key} is written by the manager`;
    if (seen.has(key.toLowerCase())) return `${key} is set twice`;
    seen.add(key.toLowerCase());
    if ([value].flat().some((item) => typeof item === 'string' && /[\r\n]/.test(item))) return `${key}: line breaks are not allowed`;
  }
  return null;
}

function parseLine(line: string): [string, CfgValue] | null {
  const array = ARRAY.exec(line);
  if (array) return [array[1]!, [...array[2]!.matchAll(new RegExp(STRING, 'g'))].map(([item]) => unquote(item))];
  const scalar = SCALAR.exec(line);
  if (!scalar) return null;
  const value = scalar[2]!;
  if (value.startsWith('"')) return [scalar[1]!, unquote(value)];
  return Number.isFinite(Number(value)) ? [scalar[1]!, Number(value)] : null;
}

/**
 * Reads serverDZ.cfg lines back into entries, the exact inverse of `renderSettings`. Blank lines
 * are skipped; anything else that is not an entry is an error, so nothing is dropped silently.
 */
export function parseSettings(text: string): Record<string, CfgValue> {
  const settings: Record<string, CfgValue> = {};
  const seen = new Map<string, number>();
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    const number = index + 1;
    if (!line) return;
    if (MISSIONS.test(line)) throw new Error(`Line ${number}: the mission is written by the manager`);
    if (line.startsWith('//') || line.startsWith('/*')) throw new Error(`Line ${number}: comments are not kept, remove it`);
    const entry = parseLine(line);
    if (!entry) throw new Error(`Line ${number}: not a valid entry, expected key = value;`);
    const [key, value] = entry;
    if (isManagedKey(key)) throw new Error(`Line ${number}: ${key} is written by the manager`);
    const earlier = seen.get(key.toLowerCase());
    if (earlier) throw new Error(`Line ${number}: ${key} is already set on line ${earlier}`);
    seen.set(key.toLowerCase(), number);
    settings[key] = value;
  });
  return settings;
}
