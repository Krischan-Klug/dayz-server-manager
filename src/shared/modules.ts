// Features for particular mods. The manager itself knows no mod: a module adds its pages and
// readers only while its mod is in the mod list, and the UI tags what a module shows with the mod.

import type { ContentConfig } from './types.js';

export const MODULES = {
  expansion: { title: 'Expansion', workshopIds: ['2572331007'] },
  cot: { title: 'Community Online Tools', workshopIds: ['1564026768'] },
  bbp: { title: 'BaseBuildingPlus', workshopIds: ['1710977250'] },
} as const satisfies Record<string, { title: string; workshopIds: readonly string[] }>;
export type ModuleId = keyof typeof MODULES;
export const MODULE_IDS = Object.keys(MODULES) as ModuleId[];

/** The modules whose mod is in the mod list, client or server side, in the order of `MODULES`. */
export function activeModules({ mods, serverMods }: Pick<ContentConfig, 'mods' | 'serverMods'>): ModuleId[] {
  const ids = new Set([...mods, ...serverMods].map((mod) => mod.id));
  return MODULE_IDS.filter((module) => MODULES[module].workshopIds.some((id) => ids.has(id)));
}
