import { HttpError } from '../errors.js';
import type { LootFlags, LootLists, LootType } from '../shared/types.js';
import { attribute, blankComments, elements, mentionedNames, withoutComments, xmlError } from './xml.js';

// A types file keeps its comments, order, indentation and whatever the editor does not know. Only
// the `<type>` elements that are edited are written again; an element is replaced where it stands.

const SCALARS = ['nominal', 'lifetime', 'restock', 'min', 'quantmin', 'quantmax', 'cost'] as const;
const REFS = ['category', 'usage', 'value', 'tag'] as const;

const FLAG_ATTRIBUTES: Record<keyof LootFlags, string> = {
  countInCargo: 'count_in_cargo',
  countInHoarder: 'count_in_hoarder',
  countInMap: 'count_in_map',
  countInPlayer: 'count_in_player',
  crafted: 'crafted',
  deloot: 'deloot',
};
const FLAG_KEYS = Object.keys(FLAG_ATTRIBUTES) as (keyof LootFlags)[];

/**
 * What the editor reads and writes inside a `<type>`: a number element, `<flags/>`, or a
 * `<category|usage|value|tag name="..."/>`. Anything else (an element with a `user` attribute, a
 * number that is not a whole number, other elements) is left where it is.
 */
const KNOWN = new RegExp(
  `<(${SCALARS.join('|')})\\s*>\\s*(-?\\d+)\\s*</\\1\\s*>|<flags(\\s[^>]*)?/>|<(${REFS.join('|')})\\s+name="([^"]*)"\\s*/>`,
  'g',
);

const emptyType = (name: string): LootType => ({
  name,
  nominal: null,
  lifetime: null,
  restock: null,
  min: null,
  quantmin: null,
  quantmax: null,
  cost: null,
  flags: null,
  category: null,
  usage: [],
  value: [],
  tag: [],
});

/** The values of one `<type>` body, and what is left of the body without them. */
function readBody(name: string, body: string): { type: LootType; rest: string[] } {
  const type = emptyType(name);
  // Comments blanked: an element inside one does not count, and the positions stay.
  const text = blankComments(body);
  let rest = '';
  let position = 0;
  for (const match of text.matchAll(KNOWN)) {
    const [whole, scalar, number, flags, ref, refName] = match;
    if (scalar) type[scalar as (typeof SCALARS)[number]] = Number(number);
    else if (ref) {
      if (ref === 'category') type.category = refName!;
      else type[ref as 'usage' | 'value' | 'tag'].push(refName!);
    } else {
      type.flags = Object.fromEntries(FLAG_KEYS.map((key) => [key, attribute(flags ?? '', FLAG_ATTRIBUTES[key]) === '1'])) as unknown as LootFlags;
    }
    rest += body.slice(position, match.index);
    position = match.index + whole.length;
  }
  rest += body.slice(position);
  return { type, rest: rest.split(/\r?\n/).map((line) => line.trim()).filter(Boolean) };
}

interface Located {
  name: string;
  start: number;
  end: number;
  body: string;
}

/** The `<type name="...">` elements that are not commented out, in document order. */
function located(xml: string): Located[] {
  return elements(blankComments(xml), 'type').flatMap(({ start, end, head, body }) => {
    const name = attribute(head, 'name');
    const bodyEnd = end - '</type>'.length;
    return name ? [{ name, start, end, body: body.length > 0 ? xml.slice(bodyEnd - body.length, bodyEnd) : '' }] : [];
  });
}

/**
 * The types of a file. Of several with one name the last counts, as it does for the game: it keeps
 * its place among the others, and the name is listed in `duplicates`.
 */
export function parseTypes(xml: string): { types: LootType[]; duplicates: string[] } {
  const last = new Map<string, Located>();
  const duplicates = new Set<string>();
  for (const entry of located(xml)) {
    if (last.has(entry.name)) duplicates.add(entry.name);
    last.delete(entry.name);
    last.set(entry.name, entry);
  }
  return { types: [...last.values()].map(({ name, body }) => readBody(name, body).type), duplicates: [...duplicates] };
}

const isBlank = (char: string | undefined) => char === ' ' || char === '\t';

/** The blanks in front of a position on its line, when nothing else is. */
function indentAt(xml: string, position: number): string {
  let start = position;
  while (start > 0 && isBlank(xml[start - 1])) start--;
  return start === 0 || xml[start - 1] === '\n' ? xml.slice(start, position) : '';
}

function render(type: LootType, indent: string, eol: string, rest: string[]): string {
  const inner = `${indent}\t`;
  const lines = SCALARS.flatMap((key) => (type[key] === null ? [] : [`<${key}>${type[key]}</${key}>`]));
  if (type.flags) {
    const flags = FLAG_KEYS.map((key) => `${FLAG_ATTRIBUTES[key]}="${type.flags![key] ? 1 : 0}"`);
    lines.push(`<flags ${flags.join(' ')}/>`);
  }
  if (type.category !== null) lines.push(`<category name="${type.category}"/>`);
  for (const ref of ['usage', 'value', 'tag'] as const) lines.push(...type[ref].map((name) => `<${ref} name="${name}"/>`));
  lines.push(...rest);
  return [`<type name="${type.name}">`, ...lines.map((line) => `${inner}${line}`), `${indent}</type>`].join(eol);
}

/**
 * Applies a save to the text of a types file: `set` replaces the last `<type>` of a name where it
 * stands, or adds a new one before `</types>`; `remove` deletes every `<type>` of those names with
 * its line. Nothing else changes. Refuses a result that is no valid XML.
 */
export function editTypes(xml: string, set: LootType[], remove: string[]): string {
  if (set.some((type) => remove.includes(type.name))) throw new HttpError(400, 'A type cannot be set and removed in one save');
  const eol = xml.includes('\r\n') ? '\r\n' : '\n';
  const found = located(xml);
  const lastOf = new Map(found.map((entry) => [entry.name, entry]));
  const gone = new Set(remove);

  const changes: { start: number; end: number; text: string }[] = [];
  for (const entry of found) {
    if (!gone.has(entry.name)) continue;
    let { start, end } = entry;
    while (isBlank(xml[start - 1])) start--;
    // The line goes with it, unless something else stands in front of the element on it.
    if (start > 0 && xml[start - 1] !== '\n') start = entry.start;
    while (isBlank(xml[end])) end++;
    if (xml[end] === '\r' && xml[end + 1] === '\n') end += 2;
    else if (xml[end] === '\n') end++;
    changes.push({ start, end, text: '' });
  }

  const added: string[] = [];
  for (const type of set) {
    const entry = lastOf.get(type.name);
    if (entry) {
      changes.push({ start: entry.start, end: entry.end, text: render(type, indentAt(xml, entry.start), eol, readBody(entry.name, entry.body).rest) });
    } else {
      added.push(render(type, '\t', eol, []));
    }
  }

  if (added.length > 0) {
    const closing = blankComments(xml).lastIndexOf('</types>');
    if (closing < 0) throw new HttpError(409, 'The file has no <types> root');
    let at = closing;
    while (isBlank(xml[at - 1])) at--;
    const lead = at === 0 || xml[at - 1] === '\n' ? '' : eol;
    changes.push({ start: at, end: at, text: `${lead}${added.map((block) => `\t${block}${eol}`).join('')}` });
  }

  let result = xml;
  for (const { start, end, text } of changes.sort((a, b) => b.start - a.start)) result = result.slice(0, start) + text + result.slice(end);
  const problem = xmlError(result);
  if (problem) throw new HttpError(409, `The file would not be valid XML (line ${problem.line}: ${problem.message}); nothing was changed`);
  return result;
}

/** The names cfglimitsdefinition.xml defines, sorted, for the lists of a type. */
export function parseLists(limits: string): LootLists {
  const text = withoutComments(limits);
  const names = (tag: string) => [...new Set(mentionedNames(text, tag))].sort((a, b) => a.localeCompare(b));
  return { categories: names('category'), usages: names('usage'), values: names('value'), tags: names('tag') };
}
