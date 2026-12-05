// The routes of every mod module. They always exist, so their access levels are checked on boot;
// each answers 409 while its mod is not in the mod list (`ensureActive`).
import type { Routes } from '../http/routes.js';
import { BBP_SETTINGS } from './bbp/bbp.js';
import { cotRoutes } from './cot/cot.js';
import { EXPANSION_SETTINGS } from './expansion/expansion.js';
import { settingsRoutes } from './settings.js';

/** The settings of every module that declares some */
const SETTINGS = [EXPANSION_SETTINGS, BBP_SETTINGS];

export const MODULE_ROUTES: Routes[] = [settingsRoutes(SETTINGS), cotRoutes];
