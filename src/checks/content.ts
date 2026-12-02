import type { ConfigFiles } from '../config/files.js';
import type { ContentConfig } from '../config/schema.js';
import { fileKind, parseCeFolders } from '../economy/core.js';
import { blocks, withoutComments, xmlError } from '../economy/xml.js';
import type { Finding } from '../shared/types.js';
import { syntaxError } from './syntax.js';

/**
 * Syntax of every XML and JSON file the server runs with, in the mission and in profiles/.
 * The game and most mods drop a broken file as a whole. Files too large to edit are skipped.
 */
function checkSyntax(files: ConfigFiles): Finding[] {
  return files.list().flatMap((file): Finding[] => {
    if (!file.editable) return [];
    const problem = syntaxError(file.path, files.text(file.path) ?? '');
    if (!problem) return [];
    return [{ severity: 'error', file: file.path, line: problem.line, message: `Invalid ${problem.kind}: ${problem.message}` }];
  });
}

/** Every file registered in cfgeconomycore.xml must exist, in that exact spelling, and match its type. */
function checkEconomyFiles(files: ConfigFiles, missionDir: string, core: string): Finding[] {
  return parseCeFolders(core).flatMap(({ folder, files: registered }) =>
    registered.flatMap((entry): Finding[] => {
      const file = `${missionDir}/${folder}/${entry.name}`;
      // Compared by name rather than by opening the file, so the result is the same on every file system.
      const actual = files.findIgnoringCase(file);
      if (actual !== file) {
        const message = actual
          ? `Registered in cfgeconomycore.xml, but the file is spelled ${actual}. Linux servers need the exact spelling.`
          : 'Registered in cfgeconomycore.xml, but the file does not exist';
        return [{ severity: 'error', file, message }];
      }
      const content = files.text(file) ?? '';
      const kind = fileKind(content);
      if (!xmlError(content) && !(kind && 'type' in kind && kind.type === entry.type)) {
        return [{ severity: 'error', file, message: `Registered as "${entry.type}", but the file content is something else` }];
      }
      return [];
    }),
  );
}

/** db/types.xml and every registered types file. */
const typeFiles = (missionDir: string, core: string) => [
  `${missionDir}/db/types.xml`,
  ...parseCeFolders(core).flatMap(({ folder, files: registered }) =>
    registered.filter((entry) => entry.type === 'types').map((entry) => `${missionDir}/${folder}/${entry.name}`),
  ),
];

/** Loot types defined more than once, in one file or across files: legal, but only one definition takes effect. */
function checkDuplicateTypes(files: ConfigFiles, missionDir: string, core: string): Finding[] {
  const definedIn = new Map<string, string[]>();
  for (const source of typeFiles(missionDir, core)) {
    for (const { name } of blocks(files.text(source) ?? '', 'type')) {
      definedIn.set(name, [...(definedIn.get(name) ?? []), source.slice(missionDir.length + 1)]);
    }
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

/** Lowercased names of the `<tag name="...">` elements of a document. */
const definedNames = (xml: string, tag: string) =>
  new Set([...withoutComments(xml).matchAll(new RegExp(`<${tag}\\s+name="([^"]*)"`, 'g'))].map((match) => match[1]!.toLowerCase()));

/** Lowercased names of the user flags defined in one section of cfglimitsdefinitionuser.xml. */
const userNames = (xml: string, section: string) =>
  definedNames(new RegExp(`<${section}>([\\s\\S]*?)</${section}>`).exec(withoutComments(xml))?.[1] ?? '', 'user');

/** Flags of loot types that the limits definitions do not define. The game ignores them and only reports them at start. */
function checkUnknownFlags(files: ConfigFiles, missionDir: string, core: string): Finding[] {
  const limitsFile = `${missionDir}/cfglimitsdefinition.xml`;
  const userFile = `${missionDir}/cfglimitsdefinitionuser.xml`;
  const limits = files.text(limitsFile);
  if (limits === null) return [];
  const user = files.text(userFile) ?? '';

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
  for (const source of typeFiles(missionDir, core)) {
    for (const { name, text } of blocks(files.text(source) ?? '', 'type')) {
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
function checkEconomyLogs(missionDir: string, core: string): Finding[] {
  const on = [...withoutComments(core).matchAll(/<default\s[^>]*>/g)].flatMap(([element]) => {
    const name = /\bname="([^"]*)"/.exec(element)?.[1];
    const value = /\bvalue="([^"]*)"/.exec(element)?.[1];
    return name && ECONOMY_DEBUG_LOGS.has(name.toLowerCase()) && value?.trim().toLowerCase() === 'true' ? [name] : [];
  });
  if (on.length === 0) return [];
  return [
    {
      severity: 'warning',
      file: `${missionDir}/cfgeconomycore.xml`,
      message: 'Economy debug logs are switched on. They fill the server log quickly; switch them off after debugging.',
      items: on,
    },
  ];
}

/** A shutdown message makes the game stop the server on its own, next to the manager's scheduled restarts. */
function checkShutdownMessage(files: ConfigFiles, missionDir: string): Finding[] {
  const file = `${missionDir}/db/messages.xml`;
  if (!/<shutdown>\s*1\s*<\/shutdown>/.test(withoutComments(files.text(file) ?? ''))) return [];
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

/** Checks the content as the server would get it, without starting it. */
export function checkContent(files: ConfigFiles, content: ContentConfig): Finding[] {
  const missionDir = `mpmissions/${content.mission}`;
  const core = files.text(`${missionDir}/cfgeconomycore.xml`);
  return [
    ...checkModOrder(content),
    ...checkSyntax(files),
    ...checkShutdownMessage(files, missionDir),
    ...(core === null
      ? [{ severity: 'error' as const, file: missionDir, message: 'Mission folder or its cfgeconomycore.xml not found' }]
      : [
          ...checkEconomyFiles(files, missionDir, core),
          ...checkEconomyLogs(missionDir, core),
          ...checkDuplicateTypes(files, missionDir, core),
          ...checkUnknownFlags(files, missionDir, core),
        ]),
  ];
}
