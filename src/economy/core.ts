import { HttpError } from '../errors.js';
import { attribute, blankComments, elements, rootElement, xmlError } from './xml.js';

// cfgeconomycore.xml can load extra economy files next to the mission's own db/ files:
//   <ce folder="some/folder"> <file name="types.xml" type="types" /> </ce>
// That keeps every mod's tables in their own files instead of pasting them into db/types.xml.

export interface CeFile {
  name: string;
  type: string;
}

export interface CeFolder {
  folder: string;
  files: CeFile[];
}

/** The mission file that registers the extra economy files. */
export const ECONOMY_CORE = 'cfgeconomycore.xml';

/**
 * The files that define loot types, relative to the mission: its own db/types.xml and every
 * registered types file.
 */
export const typesFiles = (folders: CeFolder[]): string[] => [
  'db/types.xml',
  ...folders.flatMap(({ folder, files }) => files.filter((file) => file.type === 'types').map((file) => `${folder}/${file.name}`)),
];

/** Root element of an economy file -> the `type` it is loaded as. */
const LOADABLE: Record<string, string> = {
  types: 'types',
  spawnabletypes: 'spawnabletypes',
  events: 'events',
  randompresets: 'randompresets',
  variables: 'globals',
  economy: 'economy',
  messages: 'messages',
};

/** Root element -> mission file whose entries can only be merged by hand. */
const MERGE_BY_HAND: Record<string, string> = {
  eventposdef: 'cfgeventspawns.xml',
  eventgroupdef: 'cfgeventgroups.xml',
  prototype: 'mapgroupproto.xml',
  map: 'mapgrouppos.xml',
  lists: 'cfglimitsdefinition.xml',
  user_lists: 'cfglimitsdefinitionuser.xml',
  env: 'cfgenvironment.xml',
  ignore: 'cfgignorelist.xml',
  playerspawnpoints: 'cfgplayerspawnpoints.xml',
  weather: 'cfgweather.xml',
};

/** Element that holds one entry in a file of the given type, where entries have names. */
export const ENTRY_TAG: Record<string, string> = { types: 'type', spawnabletypes: 'type', events: 'event' };

export type FileKind = { type: string } | { mergeInto: string } | null;

/** What an economy file is, judged by its root element. */
export function fileKind(xml: string): FileKind {
  const root = rootElement(xml);
  if (root && LOADABLE[root]) return { type: LOADABLE[root] };
  if (root && MERGE_BY_HAND[root]) return { mergeInto: MERGE_BY_HAND[root] };
  return null;
}

/** An attribute value the manager writes back exactly as it read it. */
const VALUE = '"[^"&<]*"';
/** The opening tag of a `<ce>` block in exactly the form `writeCeFolders` writes. */
const EXACT_HEAD = new RegExp(`^\\s+folder=${VALUE}\\s*$`);
/** One `<file>` element in exactly the form `writeCeFolders` writes, attributes in either order. */
const EXACT_FILE = new RegExp(`<file\\s+(?:name=${VALUE}\\s+type=${VALUE}|type=${VALUE}\\s+name=${VALUE})\\s*/>`, 'g');

/** The `<ce>` blocks that are not commented out, with their position and whether writing them back would keep everything they say. */
function ceBlocks(core: string) {
  const text = blankComments(core);
  return elements(text, 'ce').map(({ start, end, head, body }) => ({
    start,
    end,
    folder: attribute(head, 'folder') ?? '',
    files: [...body.matchAll(/<file\s([^>]*)>/g)].map(([, tag]) => ({ name: attribute(tag!, 'name') ?? '', type: attribute(tag!, 'type') ?? '' })),
    // Comments in the block count as unknown content too: rewriting the block would drop them.
    exact: EXACT_HEAD.test(head) && core.slice(start, end) === text.slice(start, end) && !body.replace(EXACT_FILE, '').trim(),
  }));
}

/** The `<ce>` blocks of a cfgeconomycore.xml, without those that are commented out. */
export function parseCeFolders(core: string): CeFolder[] {
  return ceBlocks(core).map(({ folder, files }) => ({ folder, files }));
}

const isBlank = (char: string | undefined) => char === ' ' || char === '\t';

/**
 * Replaces the `<ce>` blocks of a cfgeconomycore.xml that are not commented out and leaves the
 * rest of the file as it is. Refuses, before anything is written, a block it could not write back
 * as it was (other attributes, single quotes, comments inside) and a result that is no valid XML.
 */
export function writeCeFolders(core: string, folders: CeFolder[]): string {
  const blocks = ceBlocks(core);
  const unknown = blocks.find((block) => !block.exact);
  if (unknown) {
    throw new HttpError(
      409,
      `The <ce folder="${unknown.folder}"> block of cfgeconomycore.xml has content the manager cannot keep (other attributes, single quotes or comments). Edit the file in Config files instead.`,
    );
  }
  // Every block goes with the indentation before it and the line end after it.
  let stripped = '';
  let position = 0;
  for (let { start, end } of blocks) {
    while (start > position && isBlank(core[start - 1])) start--;
    while (isBlank(core[end])) end++;
    if (core[end] === '\r' && core[end + 1] === '\n') end += 2;
    else if (core[end] === '\n') end++;
    stripped += core.slice(position, start);
    position = end;
  }
  stripped += core.slice(position);
  const closing = blankComments(stripped).lastIndexOf('</economycore>');
  if (closing < 0) throw new HttpError(409, 'cfgeconomycore.xml has no <economycore> root');

  const eol = core.includes('\r\n') ? '\r\n' : '\n';
  const written = folders
    .filter((folder) => folder.files.length > 0)
    .map((folder) =>
      [
        `\t<ce folder="${folder.folder}">`,
        ...folder.files.map((file) => `\t\t<file name="${file.name}" type="${file.type}" />`),
        '\t</ce>',
      ].join(eol),
    );
  const head = stripped.slice(0, closing).trimEnd();
  const result = [head, ...written, stripped.slice(closing)].join(eol);
  const problem = xmlError(result);
  if (problem) throw new HttpError(409, `cfgeconomycore.xml would not be valid XML (line ${problem.line}: ${problem.message}); nothing was changed`);
  return result;
}
