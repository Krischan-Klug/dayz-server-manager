// Features for particular mods. The manager itself knows no mod: a module adds its pages and
// readers only while its mod is in the mod list, and the UI tags what a module shows with the mod.

import type { ContentConfig } from './types.js';

/** What server and UI know of a module; what it adds is its `ModuleDefinition` in `src/modules/registry.ts`. */
export interface ModuleInfo {
  /** The mod's name, on its tab and its tag */
  title: string;
  /** The mod is in the mod list under any of these */
  workshopIds: readonly string[];
  /** Why a run can have no chat although players chatted, after the title: the setting that writes it */
  chatHint?: string;
}

const MODULE_INFO = {
  expansion: {
    title: 'Expansion',
    workshopIds: ['2572331007'],
    chatHint: 'writes its channels to the admin log only with “Write chat to the admin log” on',
  },
  cot: { title: 'Community Online Tools', workshopIds: ['1564026768'] },
  bbp: { title: 'BaseBuildingPlus', workshopIds: ['1710977250'] },
} as const satisfies Record<string, ModuleInfo>;
export type ModuleId = keyof typeof MODULE_INFO;
export const MODULES: Record<ModuleId, ModuleInfo> = MODULE_INFO;
export const MODULE_IDS = Object.keys(MODULES) as ModuleId[];

/** The modules whose mod is in the mod list, client or server side, in the order of `MODULES`. */
export function activeModules({ mods, serverMods }: Pick<ContentConfig, 'mods' | 'serverMods'>): ModuleId[] {
  const ids = new Set([...mods, ...serverMods].map((mod) => mod.id));
  return MODULE_IDS.filter((module) => MODULES[module].workshopIds.some((id) => ids.has(id)));
}
