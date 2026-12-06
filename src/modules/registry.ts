// Every mod module, by the id `src/shared/modules.ts` gives it. A module is a folder that exports its
// `ModuleDefinition`; this is the one place the core learns of it. The routes always exist, so their
// access levels are checked on boot; each answers 409 while its mod is not in the mod list.
import type { Routes } from '../http/routes.js';
import type { ModuleChat } from '../players/chat.js';
import { MODULE_IDS, type ModuleId } from '../shared/modules.js';
import { BBP_MODULE } from './bbp/bbp.js';
import { COT_MODULE } from './cot/cot.js';
import { EXPANSION_MODULE } from './expansion/expansion.js';
import type { ModuleDefinition } from './module.js';
import { settingsRoutes } from './settings.js';

const DEFINITIONS: Record<ModuleId, ModuleDefinition> = {
  expansion: EXPANSION_MODULE,
  cot: COT_MODULE,
  bbp: BBP_MODULE,
};

export const MODULE_ROUTES: Routes[] = [
  settingsRoutes(Object.fromEntries(MODULE_IDS.flatMap((id) => (DEFINITIONS[id].settings ? [[id, DEFINITIONS[id].settings]] : [])))),
  ...MODULE_IDS.flatMap((id) => DEFINITIONS[id].routes ?? []),
];

/** The chat formats of these modules, for those whose mod writes chat into the admin log. */
export const chatFormats = (modules: readonly ModuleId[]): ModuleChat[] =>
  modules.flatMap((module) => {
    const read = DEFINITIONS[module].chat;
    return read ? [{ module, read }] : [];
  });

