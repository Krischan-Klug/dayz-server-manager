// Expansion: its settings files, page by page, typed from its catalogue (`declare.ts`), described by
// topic in `pages/`. Every value of a file a page shows is on a page; a file no page shows whole gets
// a page of its own. And its chat channels in the admin log (`chat.ts`).
import type { ModuleDefinition } from '../module.js';
import { modSettings } from '../settings.js';
import { expansionChat } from './chat.js';
import { expansionPages, type ExpansionPage } from './declare.js';
import { AI_PAGES } from './pages/ai.js';
import { BASEBUILDING_PAGES } from './pages/basebuilding.js';
import { BOOK_PAGES } from './pages/book.js';
import { CHAT_PAGES } from './pages/chat.js';
import { GENERAL_PAGES } from './pages/general.js';
import { HARDLINE_PAGES } from './pages/hardline.js';
import { LOG_PAGES } from './pages/logs.js';
import { MAP_PAGES } from './pages/map.js';
import { MARKET_PAGES } from './pages/market.js';
import { MISSION_PAGES } from './pages/missions.js';
import { RAID_PAGES } from './pages/raid.js';
import { SAFEZONE_PAGES } from './pages/safezones.js';
import { SPAWN_PAGES } from './pages/spawn.js';
import { STORAGE_PAGES } from './pages/storage.js';
import { VEHICLE_PAGES } from './pages/vehicles.js';

/** The pages in the order of the tab */
export const EXPANSION_PAGES: ExpansionPage[] = [
  ...GENERAL_PAGES,
  ...CHAT_PAGES,
  ...MAP_PAGES,
  ...VEHICLE_PAGES,
  ...BASEBUILDING_PAGES,
  ...RAID_PAGES,
  ...SAFEZONE_PAGES,
  ...SPAWN_PAGES,
  ...MISSION_PAGES,
  ...AI_PAGES,
  ...MARKET_PAGES,
  ...STORAGE_PAGES,
  ...HARDLINE_PAGES,
  ...BOOK_PAGES,
  ...LOG_PAGES,
];

export const EXPANSION_SETTINGS = modSettings(expansionPages(EXPANSION_PAGES));

export const EXPANSION_MODULE: ModuleDefinition = { settings: EXPANSION_SETTINGS, chat: expansionChat };
