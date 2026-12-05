// Expansion's settings, Spawn: SpawnSettings. What each value does is read from Expansion's respawn handler
// (`ExpansionRespawnHandlerModule`) and `MissionServer.EquipCharacter`.
import type { ExpansionPage, FieldOverride } from '../declare.js';

/** The spawn menu opens only with spawn selection on (`OnClientNew` → `StartSpawnSelection`). */
const SELECTION: FieldOverride['when'] = { path: 'EnableSpawnSelection', equals: [1], reason: 'Only with the spawn menu on.' };
/** `EquipCharacter` leaves new characters to the game unless custom clothing is on. */
const CUSTOM: FieldOverride['when'] = { path: 'StartingClothing.EnableCustomClothing', equals: [1], reason: 'Only with custom clothing on.' };
/** The clothing lists are skipped when loadouts dress the character. */
const LISTS: FieldOverride['when'] = { path: 'UseLoadouts', equals: [0], reason: 'Only without loadouts.' };
const LOADOUTS: FieldOverride['when'] = { path: 'UseLoadouts', equals: [1], reason: 'Only with loadouts on.' };
const GEAR: FieldOverride['when'] = { path: 'StartingGear.EnableStartingGear', equals: [1], reason: 'Only with starting gear on.' };
const COOLDOWNS: FieldOverride['when'] = { path: 'EnableRespawnCooldowns', equals: [1], reason: 'Only with cooldowns on.' };
const PUNISH: FieldOverride['when'] = { path: 'PunishMultispawn', equals: [1], reason: 'Only with the penalty on.' };

/** The clothing lists by slot */
const CLOTHING: Record<string, string> = {
  Headgear: 'Headgear',
  Glasses: 'Glasses',
  Masks: 'Masks',
  Tops: 'Tops',
  Vests: 'Vests',
  Gloves: 'Gloves',
  Pants: 'Trousers',
  Belts: 'Belts',
  Shoes: 'Shoes',
  Armbands: 'Armbands',
  Backpacks: 'Backpacks',
};

/** The item lists of the starting gear, by where the items go */
const GEAR_LISTS: Record<string, string> = {
  UpperGear: 'In the top',
  PantsGear: 'In the trousers',
  VestGear: 'In the vest',
  BackpackGear: 'In the backpack',
};

/** A starting gear item's fields, as table columns or in an object */
const gearItem = (path: string): Record<string, FieldOverride> => ({
  [`${path}.ClassName`]: { label: 'Item', help: 'Class name, e.g. Rag.' },
  [`${path}.Quantity`]: { label: 'Quantity', help: 'Stacks and ammo: how many. Other items: how full, in %. -1: as the item comes.' },
  [`${path}.Attachments`]: { label: 'Attachments', help: 'Class names put on the item, e.g. a magazine or a scope.' },
});

export const SPAWN_PAGES: ExpansionPage[] = [
  {
    id: 'spawn',
    title: 'Spawn',
    file: 'SpawnSettings.json',
    sections: [
      { title: 'Spawn menu', fields: ['EnableSpawnSelection', 'SpawnLocations', 'SpawnOnTerritory', 'CreateDeathMarker', 'BackgroundImagePath'] },
      { title: 'Cooldowns', fields: ['EnableRespawnCooldowns', 'RespawnCooldown', 'TerritoryRespawnCooldown', 'PunishMultispawn', 'PunishCooldown', 'PunishTimeframe'] },
      { title: 'New characters', fields: ['SpawnHealthValue', 'SpawnEnergyValue', 'SpawnWaterValue'] },
      {
        title: 'Clothing',
        help: 'Clothing lists hold class names, e.g. TShirt_Blue: a new character gets one random item from each list; an empty list leaves the slot empty.',
        fields: ['StartingClothing', 'UseLoadouts', 'MaleLoadouts', 'FemaleLoadouts'],
      },
      {
        title: 'Starting gear',
        help: 'Items a new character gets on top of the clothing. What does not fit lands in a temporary container next to the character.',
        fields: ['StartingGear'],
      },
    ],
    rest: 'File',
    fields: {
      m_Version: { label: 'Version' },
      EnableSpawnSelection: { label: 'Spawn menu', help: 'New characters pick where to spawn on a map.' },
      SpawnLocations: {
        label: 'Spawn places',
        help: 'Edited as JSON: each place has a Name, a list of Positions (one is picked at random) and UseCooldown.',
        when: SELECTION,
      },
      SpawnOnTerritory: { label: 'Spawn at own territory', help: 'Members of a territory can also spawn at its flag.', when: SELECTION },
      CreateDeathMarker: { label: 'Mark place of death', help: 'Shows where the character died on the map of the spawn menu.', when: SELECTION },
      BackgroundImagePath: { label: 'Background image', help: 'Image behind the spawn menu, a path inside a mod. Empty: none.', when: SELECTION },

      EnableRespawnCooldowns: { label: 'Cooldowns', help: 'A place can be used again only after its cooldown. Applies to places with UseCooldown.', when: SELECTION },
      RespawnCooldown: { label: 'Cooldown', unit: 's', min: 0, when: COOLDOWNS },
      TerritoryRespawnCooldown: { label: 'Territory cooldown', unit: 's', min: 0, when: COOLDOWNS },
      PunishMultispawn: { label: 'Penalty for respawning', help: 'Spawning at the same place again soon adds to its cooldown.', when: COOLDOWNS },
      PunishCooldown: { label: 'Penalty', help: 'Added to the cooldown each time.', unit: 's', min: 0, when: PUNISH },
      PunishTimeframe: { label: 'Penalty window', help: 'A spawn at the same place within this time counts.', unit: 's', min: 0, when: PUNISH },

      SpawnHealthValue: { label: 'Health', help: '100 is full. 0 leaves the game’s value.', min: 0, max: 100 },
      SpawnEnergyValue: { label: 'Food', help: 'In the game’s own units; a value above the maximum is ignored.', min: 0 },
      SpawnWaterValue: { label: 'Water', help: 'In the game’s own units; a value above the maximum is ignored.', min: 0 },

      StartingClothing: { label: 'Clothing lists' },
      StartingGear: { label: 'Starting gear' },
      'StartingClothing.EnableCustomClothing': {
        label: 'Custom clothing',
        help: 'Expansion dresses new characters (clothing lists or loadouts, then starting gear). Off: the game’s own starting clothes, and no starting gear.',
      },
      UseLoadouts: { label: 'Use loadouts', help: 'Dress new characters from loadout files instead of the clothing lists.', when: CUSTOM },
      MaleLoadouts: { label: 'Male loadouts', when: LOADOUTS },
      FemaleLoadouts: { label: 'Female loadouts', when: LOADOUTS },
      'MaleLoadouts[].Loadout': { label: 'Loadout', help: 'File name in profiles/ExpansionMod/Loadouts, without .json.' },
      'MaleLoadouts[].Chance': { label: 'Chance', help: '0 to 1; -1 picks any loadout of the list at random.', max: 1 },
      'FemaleLoadouts[].Loadout': { label: 'Loadout', help: 'File name in profiles/ExpansionMod/Loadouts, without .json.' },
      'FemaleLoadouts[].Chance': { label: 'Chance', help: '0 to 1; -1 picks any loadout of the list at random.', max: 1 },

      'StartingClothing.SetRandomHealth': { label: 'Random wear', help: 'Clothes start in a random condition.', when: LISTS },
      ...Object.fromEntries(Object.entries(CLOTHING).map(([slot, label]) => [`StartingClothing.${slot}`, { label, when: LISTS }])),

      'StartingGear.EnableStartingGear': { label: 'Give starting gear', when: CUSTOM },
      'StartingGear.ApplyEnergySources': { label: 'Add batteries', help: 'Items that take a 9V battery get one.', when: GEAR },
      'StartingGear.SetRandomHealth': { label: 'Random wear', help: 'Items start in a random condition.', when: GEAR },
      ...Object.fromEntries(Object.entries(GEAR_LISTS).map(([list, label]) => [`StartingGear.${list}`, { label, when: GEAR, template: { ClassName: '', Quantity: -1, Attachments: [] } }])),
      ...Object.fromEntries(Object.keys(GEAR_LISTS).flatMap((list) => Object.entries(gearItem(`StartingGear.${list}[]`)))),
      'StartingGear.PrimaryWeapon': { label: 'Primary weapon', when: GEAR },
      'StartingGear.SecondaryWeapon': { label: 'Secondary weapon', when: GEAR },
      ...gearItem('StartingGear.PrimaryWeapon'),
      ...gearItem('StartingGear.SecondaryWeapon'),
    },
  },
];
