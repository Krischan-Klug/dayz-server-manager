import { missionPath, type ConfigFiles } from '../config/files.js';
import type { ContentConfig } from '../config/schema.js';
import { fileKind, parseCeFolders, type CeFolder } from '../economy/core.js';
import { blocks, mentionedNames, withoutComments } from '../economy/xml.js';
import type { Finding } from '../shared/types.js';
import { syntaxError } from './syntax.js';

/** The config files of the current mission and of profiles/ that can be edited, each read once, by path. */
type Texts = Map<string, string>;

/** The loot types of one types file. */
interface TypeFile {
  /** Relative to the mission */
  file: string;
  types: { name: string; text: string }[];
}

/**
 * Syntax of every XML and JSON file the server runs with, in the mission and in profiles/.
 * The game and most mods drop a broken file as a whole. Files too large to edit are skipped.
 */
function checkSyntax(texts: Texts): Finding[] {
  return [...texts].flatMap(([file, text]): Finding[] => {
    const problem = syntaxError(file, text);
    if (!problem) return [];
    return [{ severity: 'error', file, line: problem.line, message: `Invalid ${problem.kind}: ${problem.message}` }];
  });
}

/**
 * Every file registered in cfgeconomycore.xml must exist, in that exact spelling, and match its
 * type. A file that is broken (`broken`) or too large to read is not judged by its content.
 */
function checkEconomyFiles(files: ConfigFiles, texts: Texts, broken: Set<string>, mission: string, folders: CeFolder[]): Finding[] {
  return folders.flatMap(({ folder, files: registered }) =>
    registered.flatMap((entry): Finding[] => {
      const file = missionPath(mission, folder, entry.name);
      // Compared by name rather than by opening the file, so the result is the same on every file system.
      const actual = files.findIgnoringCase(file);
      if (actual !== file) {
        const message = actual
          ? `Registered in cfgeconomycore.xml, but the file is spelled ${actual}. Linux servers need the exact spelling.`
          : 'Registered in cfgeconomycore.xml, but the file does not exist';
        return [{ severity: 'error', file, message }];
      }
      const content = texts.get(file);
      if (content === undefined || broken.has(file)) return [];
      const kind = fileKind(content);
      if (kind && 'type' in kind && kind.type === entry.type) return [];
      return [{ severity: 'error', file, message: `Registered as "${entry.type}", but the file content is something else` }];
    }),
  );
}

/** db/types.xml and every registered types file, with their loot types. */
function typeFiles(texts: Texts, mission: string, folders: CeFolder[]): TypeFile[] {
  const files = [
    'db/types.xml',
    ...folders.flatMap(({ folder, files: registered }) => registered.filter((entry) => entry.type === 'types').map((entry) => `${folder}/${entry.name}`)),
  ];
  return files.map((file) => ({ file, types: blocks(texts.get(missionPath(mission, file)) ?? '', 'type') }));
}

/** Loot types defined more than once, in one file or across files: legal, but only one definition takes effect. */
function checkDuplicateTypes(typeFiles: TypeFile[]): Finding[] {
  const definedIn = new Map<string, string[]>();
  for (const { file, types } of typeFiles) {
    for (const { name } of types) definedIn.set(name, [...(definedIn.get(name) ?? []), file]);
  }
  const duplicates = [...definedIn].filter(([, where]) => where.length > 1);
  if (duplicates.length === 0) return [];
  return [
    {
      severity: 'warning',
      message: 'Loot types defined more than once. The game uses the definition it loads last.',
      items: duplicates.map(([name, where]) => `${name} (${where.join(', ')})`),
    },
  ];
}

type FlagKind = 'usage' | 'value' | 'category' | 'tag';
const FLAG = /<(usage|value|category|tag)\s+(name|user)="([^"]*)"/g;
const FLAG_LABELS: Record<FlagKind | 'user', string> = {
  usage: 'usage flags',
  value: 'value flags',
  category: 'categories',
  tag: 'tags',
  user: 'user flags',
};

/** Lowercased names of the `<tag name="...">` elements of a document that are not commented out. */
const definedNames = (xml: string, tag: string) => new Set(mentionedNames(withoutComments(xml), tag).map((name) => name.toLowerCase()));

/** Lowercased names of the user flags defined in one section of cfglimitsdefinitionuser.xml. */
function userNames(xml: string, section: string): Set<string> {
  const text = withoutComments(xml);
  const start = text.indexOf(`<${section}>`);
  const end = start < 0 ? -1 : text.indexOf(`</${section}>`, start);
  return definedNames(end < 0 ? '' : text.slice(start, end), 'user');
}

/** Flags of loot types that the limits definitions do not define. The game ignores them and only reports them at start. */
function checkUnknownFlags(texts: Texts, mission: string, typeFiles: TypeFile[]): Finding[] {
  const limitsFile = missionPath(mission, 'cfglimitsdefinition.xml');
  const userFile = missionPath(mission, 'cfglimitsdefinitionuser.xml');
  const limits = texts.get(limitsFile);
  if (limits === undefined) return [];
  const user = texts.get(userFile) ?? '';

  const defined: Record<FlagKind, Set<string>> = {
    usage: definedNames(limits, 'usage'),
    value: definedNames(limits, 'value'),
    category: definedNames(limits, 'category'),
    tag: definedNames(limits, 'tag'),
  };
  const userDefined: Partial<Record<FlagKind, Set<string>>> = {
    usage: userNames(user, 'usageflags'),
    value: userNames(user, 'valueflags'),
  };

  const unknown = new Map<FlagKind | 'user', Set<string>>();
  for (const { types } of typeFiles) {
    for (const { name, text } of types) {
      for (const [, kind, attribute, flag] of text.matchAll(FLAG)) {
        const known = attribute === 'name' ? defined[kind as FlagKind] : userDefined[kind as FlagKind];
        if (known?.has(flag!.toLowerCase())) continue;
        const group = attribute === 'name' ? (kind as FlagKind) : 'user';
        unknown.set(group, (unknown.get(group) ?? new Set()).add(`${name} (${flag})`));
      }
    }
  }
  return [...unknown].map(([group, items]): Finding => {
    const file = group === 'user' ? userFile : limitsFile;
    return {
      severity: 'warning',
      file,
      message: `Loot types use ${FLAG_LABELS[group]} that ${file.split('/').at(-1)} does not define. The game ignores them.`,
      items: [...items],
    };
  });
}

/**
 * Debug logs of the economy, switched in the `<defaults>` of cfgeconomycore.xml. The warnings
 * `log_hivewarning` and `log_missionfilewarning` are on by default and not meant here.
 */
const ECONOMY_DEBUG_LOGS = new Set([
  'log_ce_loop',
  'log_ce_dynamicevent',
  'log_ce_vehicle',
  'log_ce_lootspawn',
  'log_ce_lootcleanup',
  'log_ce_lootrespawn',
  'log_ce_statistics',
  'log_ce_zombie',
  'log_ce_animal',
  'log_storageinfo',
]);

/** Economy debug logs left on; one of them alone can make up most of the server log. */
function checkEconomyLogs(mission: string, core: string): Finding[] {
  const on = [...withoutComments(core).matchAll(/<default\s[^>]*>/g)].flatMap(([element]) => {
    const name = /\bname="([^"]*)"/.exec(element)?.[1];
    const value = /\bvalue="([^"]*)"/.exec(element)?.[1];
    return name && ECONOMY_DEBUG_LOGS.has(name.toLowerCase()) && value?.trim().toLowerCase() === 'true' ? [name] : [];
  });
  if (on.length === 0) return [];
  return [
    {
      severity: 'warning',
      file: missionPath(mission, 'cfgeconomycore.xml'),
      message: 'Economy debug logs are switched on. They fill the server log quickly; switch them off after debugging.',
      items: on,
    },
  ];
}

/** A shutdown message makes the game stop the server on its own, next to the manager's scheduled restarts. */
function checkShutdownMessage(texts: Texts, mission: string): Finding[] {
  const file = missionPath(mission, 'db', 'messages.xml');
  if (!/<shutdown>\s*1\s*<\/shutdown>/.test(withoutComments(texts.get(file) ?? ''))) return [];
  return [{ severity: 'warning', file, message: 'Contains a shutdown message. The game would stop the server by itself, next to the restarts scheduled in the server config.' }];
}

/** Mods that require a Workshop item that is not in the list, or that load before an item they require. */
export function checkModOrder(content: Pick<ContentConfig, 'mods' | 'serverMods'>): Finding[] {
  const all = [...content.mods, ...content.serverMods];
  const position = new Map(all.map((mod, index) => [mod.id, index]));
  const missing: string[] = [];
  const early: string[] = [];
  all.forEach((mod, index) => {
    const label = mod.title ?? mod.name;
    for (const required of mod.requires ?? []) {
      const at = position.get(required);
      if (at === undefined) missing.push(`${label} requires Workshop item ${required}`);
      else if (at > index) early.push(`${label} before ${all[at]!.title ?? all[at]!.name}`);
    }
  });
  return [
    ...(missing.length ? [{ severity: 'warning' as const, message: 'Mods require Workshop items that are not in the mod list.', items: missing }] : []),
    ...(early.length ? [{ severity: 'warning' as const, message: 'Mods are loaded before mods they require. Move them further down.', items: early }] : []),
  ];
}

/** Checks the content as the server would get it, without starting it. Every file is read and parsed once. */
export function checkContent(files: ConfigFiles, content: ContentConfig): Finding[] {
  const { mission } = content;
  const texts: Texts = new Map(files.list().flatMap((file) => (file.editable ? [[file.path, files.read(file.path).content] as const] : [])));
  const syntax = checkSyntax(texts);
  const core = texts.get(missionPath(mission, 'cfgeconomycore.xml'));
  if (core === undefined) {
    const missing: Finding = files.findIgnoringCase(missionPath(mission))
      ? { severity: 'error', file: missionPath(mission, 'cfgeconomycore.xml'), message: 'The mission has no cfgeconomycore.xml' }
      : { severity: 'error', file: missionPath(mission), message: 'Mission folder not found' };
    return [...checkModOrder(content), ...syntax, ...checkShutdownMessage(texts, mission), missing];
  }
  const folders = parseCeFolders(core);
  const types = typeFiles(texts, mission, folders);
  const broken = new Set(syntax.map((finding) => finding.file!));
  return [
    ...checkModOrder(content),
    ...syntax,
    ...checkShutdownMessage(texts, mission),
    ...checkEconomyFiles(files, texts, broken, mission, folders),
    ...checkEconomyLogs(mission, core),
    ...checkDuplicateTypes(types),
    ...checkUnknownFlags(texts, mission, types),
  ];
}
