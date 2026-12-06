// Expansion's settings, Storage: PersonalStorageSettings (the storage menu at a storage point),
// PersonalStorageNewSettings (the personal storage container). What each does is read from Expansion's
// personal storage scripts.
import type { ExpansionPage } from '../declare.js';

const NEW = 'PersonalStorageNewSettings.json';

/** The storage menu's action returns false while Enabled is off, so nothing of the menu takes effect. */
const STORAGE = { path: 'Enabled', equals: [true], reason: 'Only with personal storage on' };

export const STORAGE_PAGES: ExpansionPage[] = [
  {
    id: 'storage',
    title: 'Storage',
    file: 'PersonalStorageSettings.json',
    also: [{ file: NEW, rest: 'Container file' }],
    sections: [
      {
        title: 'Personal storage',
        help: 'Players store items through a menu at a storage point.',
        fields: ['Enabled', 'MaxItemsPerStorage', 'ExcludedClassNames', 'UsePersonalStorageCase', 'MenuCategories'],
      },
      {
        title: 'Storage container',
        help: 'Expansion’s newer personal storage: a container only its owner opens, growing by level.',
        fields: [`${NEW}:UseCategoryMenu`, `${NEW}:ExcludedItems`, `${NEW}:StorageLevels`],
      },
    ],
    rest: 'File',
    fields: {
      m_Version: { label: 'Version' },
      Enabled: { label: 'Personal storage' },
      MaxItemsPerStorage: { label: 'Items per player', help: '-1: no limit.', when: STORAGE },
      ExcludedClassNames: { label: 'Not storable', help: 'Class names that can’t be stored; subclasses count too.', when: STORAGE },
      UsePersonalStorageCase: { label: 'Case returns on death', help: 'A player’s own protective case goes back into their storage when they die.' },
      MenuCategories: { label: 'Menu categories', help: 'The menu’s categories: which class names each includes and excludes, with sub-categories.', when: STORAGE },
      [`${NEW}:UseCategoryMenu`]: { label: 'Category menu', help: 'Off: the container opens in the inventory.' },
      [`${NEW}:ExcludedItems`]: { label: 'Not storable', help: 'Class names that can’t go into the container; subclasses count too.' },
      [`${NEW}:StorageLevels`]: {
        label: 'Levels',
        help: 'By level: reputation or quest needed, attachment slots left out, and whether attachments may hold cargo.',
      },
    },
  },
];
