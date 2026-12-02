import { HttpError } from '../errors.js';
import { attribute, elements, rootElement, withoutComments } from './xml.js';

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

/** The `<ce>` blocks of a cfgeconomycore.xml, without those that are commented out. */
export function parseCeFolders(core: string): CeFolder[] {
  return elements(withoutComments(core), 'ce').map(({ head, body }) => ({
    folder: attribute(head, 'folder') ?? '',
    files: [...body.matchAll(/<file\s([^>]*)>/g)].map(([, tag]) => ({
      name: attribute(tag!, 'name') ?? '',
      type: attribute(tag!, 'type') ?? '',
    })),
  }));
}

const isBlank = (char: string | undefined) => char === ' ' || char === '\t';

/** Replaces all `<ce>` blocks of a cfgeconomycore.xml and leaves the rest of the file as it is. */
export function writeCeFolders(core: string, folders: CeFolder[]): string {
  // Every block goes with the indentation before it and the line end after it.
  let stripped = '';
  let position = 0;
  for (let { start, end } of elements(core, 'ce')) {
    while (start > position && isBlank(core[start - 1])) start--;
    while (isBlank(core[end])) end++;
    if (core[end] === '\r' && core[end + 1] === '\n') end += 2;
    else if (core[end] === '\n') end++;
    stripped += core.slice(position, start);
    position = end;
  }
  stripped += core.slice(position);
  const closing = stripped.lastIndexOf('</economycore>');
  if (closing < 0) throw new HttpError(409, 'cfgeconomycore.xml has no <economycore> root');

  const eol = core.includes('\r\n') ? '\r\n' : '\n';
  const blocks = folders
    .filter((folder) => folder.files.length > 0)
    .map((folder) =>
      [
        `\t<ce folder="${folder.folder}">`,
        ...folder.files.map((file) => `\t\t<file name="${file.name}" type="${file.type}" />`),
        '\t</ce>',
      ].join(eol),
    );
  const head = stripped.slice(0, closing).trimEnd();
  return [head, ...blocks, stripped.slice(closing)].join(eol);
}
