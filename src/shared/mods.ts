// What server and UI both say about the mods of the mod list.
import type { ModInfo, ModListChange } from './types.js';

/** A mod as the rules here need it: `content.yaml` holds it like this. */
interface ListedMod {
  id: string;
  /** Folder name on the server */
  name: string;
  /** Workshop title, when known */
  title?: string;
  /** Workshop ids of the items this mod requires */
  requires?: string[];
}

/** The folder of a mission that holds what the manager files per mod, each mod in a folder of its name. */
export const MODS_FOLDER = 'mods';

/** What a mod is called wherever people read it: its Workshop title, or its folder name while that is unknown. */
export const modTitle = (mod: Pick<ListedMod, 'name' | 'title'>): string => mod.title ?? mod.name;

/** A mod as archives and the history name it. */
export const modInfo = (mod: ListedMod): ModInfo => ({ id: mod.id, name: mod.name, title: modTitle(mod) });

/** How a mod list changes from `current` to `next`. */
export function listChange(current: ListedMod[], next: ListedMod[]): ModListChange {
  const ids = (mods: ListedMod[]) => new Set(mods.map((mod) => mod.id));
  const [before, after] = [ids(current), ids(next)];
  /** The mods that are in both lists, in the order of this one */
  const common = (mods: ListedMod[], other: Set<string>) => mods.filter((mod) => other.has(mod.id)).map((mod) => mod.id).join(' ');
  return {
    added: next.filter((mod) => !before.has(mod.id)).map(modInfo),
    removed: current.filter((mod) => !after.has(mod.id)).map(modInfo),
    reordered: common(current, after) !== common(next, before),
  };
}

/** The mods of `current` in the order of `earlier`; mods it did not have follow, in their order. */
export function inOrderOf<T extends Pick<ListedMod, 'id'>>(current: T[], earlier: Pick<ListedMod, 'id'>[]): T[] {
  const rank = new Map(earlier.map((mod, index) => [mod.id, index]));
  const known = current.filter((mod) => rank.has(mod.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
  return [...known, ...current.filter((mod) => !rank.has(mod.id))];
}

/** What is wrong with a mod's place in the load order. */
export type OrderProblem =
  /** It requires a Workshop item that is not in the mod list */
  | { kind: 'missing'; id: string }
  /** It loads before a mod it requires */
  | { kind: 'early'; before: ListedMod };

/**
 * The load order rule: every Workshop item a mod requires is in the list and loads before it.
 * Takes the mods in load order (client mods, then server mods) and answers the problems of each, by index.
 */
export function orderProblems(mods: ListedMod[]): OrderProblem[][] {
  const position = new Map(mods.map((mod, index) => [mod.id, index]));
  return mods.map((mod, index) =>
    (mod.requires ?? []).flatMap((id): OrderProblem[] => {
      const at = position.get(id);
      if (at === undefined) return [{ kind: 'missing', id }];
      return at > index ? [{ kind: 'early', before: mods[at]! }] : [];
    }),
  );
}
