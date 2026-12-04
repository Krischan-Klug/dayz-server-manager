import { MODS_FOLDER } from '../../../../src/shared/mods';
import type { FileChange, PackagePreview } from '../../../../src/shared/types';

/** The changes of one origin: the game's own mission files, a folder that came with a mod or by hand, or loose files. */
export interface ChangeGroup {
  /** `DayZ`, a folder with its slash, or `Other` */
  name: string;
  files: {
    change: FileChange;
    /** The path as the group shows it: without what its name already says */
    label: string;
  }[];
}

/** The game's own mission files, as its stock missions have them */
const GAME = 'DayZ';
/** Files that lie in no folder */
const LOOSE = 'Other';

/**
 * The group of a path inside the mission folder or inside profiles/, and the path without the
 * group's folder. `gameFiles` is set for the mission, whose layout the game and the manager know.
 */
function groupOf(parts: string[], gameFiles?: Set<string>): { name: string; label: string } {
  const [top, second] = parts;
  if (gameFiles?.has(top!)) return { name: GAME, label: parts.join('/') };
  if (parts.length === 1) return { name: LOOSE, label: top! };
  // What the manager files per mod in the mission is one group per mod.
  const depth = gameFiles && top === MODS_FOLDER && parts.length > 2 ? 2 : 1;
  return { name: `${depth === 2 ? `${top}/${second}` : top}/`, label: parts.slice(depth).join('/') };
}

/** The order of the groups: the game's own first, then the folders by name, loose files last. */
const rank = (name: string) => (name === GAME ? 0 : name === LOOSE ? 2 : 1);

function grouped(entries: { change: FileChange; parts: string[] }[], gameFiles?: Set<string>): ChangeGroup[] {
  const groups = new Map<string, ChangeGroup>();
  for (const { change, parts } of entries) {
    const { name, label } = groupOf(parts, gameFiles);
    const group = groups.get(name) ?? { name, files: [] };
    group.files.push({ change, label });
    groups.set(name, group);
  }
  return [...groups.values()].sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
}

/**
 * The changes of a package by where they come from, so a long list reads as a few lines: the
 * mission's files as the game's own and one group per folder that a mod or the admin added, the
 * profiles/ files as one group per folder, which is a mod's.
 */
export function groupChanges({ files, gameFiles }: Pick<PackagePreview, 'files' | 'gameFiles'>): { mission: ChangeGroup[]; profiles: ChangeGroup[] } {
  const inProfiles = (change: FileChange) => change.path.startsWith('profiles/');
  // `mpmissions/<mission>/…` and `profiles/…`: the group starts below these.
  const below = (depth: number) => (change: FileChange) => ({ change, parts: change.path.split('/').slice(depth) });
  return {
    mission: grouped(files.filter((change) => !inProfiles(change)).map(below(2)), new Set(gameFiles)),
    profiles: grouped(files.filter(inProfiles).map(below(1))),
  };
}

/** What a group changes, in words: `2 changed, 1 added`. */
export function summaryOf({ files }: ChangeGroup): string {
  return (['changed', 'added', 'removed'] as const)
    .map((kind) => ({ kind, count: files.filter(({ change }) => change.kind === kind).length }))
    .filter(({ count }) => count > 0)
    .map(({ kind, count }) => `${count} ${kind}`)
    .join(', ');
}
