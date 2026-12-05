// BaseBuildingPlus: its settings file. The cement mixer locations are positions and stay with Config → Files.
import type { ModSettingField } from '../../shared/types.js';
import { settingsCard } from '../settings.js';

const FILE = 'profiles/BaseBuildingPlus/BBP_Settings.json';

const toggle = (key: string, label: string, help?: string): ModSettingField => ({ file: FILE, key: `BBP_${key}`, label, kind: 'switch', help });
const seconds = (key: string, label: string, help?: string): ModSettingField => ({
  file: FILE,
  key: `BBP_${key}`,
  label,
  kind: 'number',
  min: 0,
  max: 86_400,
  unit: 's',
  help,
});
const damage = (key: string, label: string): ModSettingField => ({
  file: FILE,
  key: `BBP_${key}`,
  label,
  kind: 'number',
  min: 0,
  max: 100_000,
  help: 'Damage the tool takes per action.',
});
const tools = (key: string, label: string): ModSettingField => ({
  file: FILE,
  key: `BBP_${key}`,
  label,
  kind: 'list',
  help: 'Item class names, e.g. Hammer.',
});

export const BBP_SETTINGS = settingsCard('bbp', 'settings', [
  {
    title: 'Building',
    fields: [
      toggle('BaseBuildAnywhere', 'Build BBP parts anywhere', 'Off: only inside a territory.'),
      toggle('FlagBuildAnywhere', 'Build flags anywhere'),
      toggle('TentBuildAnywhere', 'Pitch tents anywhere'),
      toggle('VanillaBuildAnywhere', 'Build vanilla fences and watchtowers anywhere'),
      toggle('CraftWorkbenchRequiresPermit', 'Workbench needs a building permit', 'Crafting the BBP workbench takes a permit item.'),
      toggle('DisableCraftVanillaFence', 'No crafting of vanilla fences'),
      toggle('DisableCraftVanillaWatchtower', 'No crafting of vanilla watchtowers'),
      toggle('AdvancedRotation', 'Advanced rotation'),
      toggle('FloatingPlacement', 'Floating placement', 'Parts can be placed without ground below them.'),
      toggle('CanRaiseAndLowerHologram', 'Raise and lower the placement preview'),
      toggle('HologramHasCollision', 'Placement preview collides with objects'),
      seconds('BuildTime', 'Build time', 'Per building step.'),
      toggle('DisableDismantle', 'No dismantling'),
      seconds('DismantleTime', 'Dismantle time', 'Per step.'),
    ],
  },
  {
    title: 'Attachments & locks',
    fields: [
      toggle('RequireVanillaCodeLockBattery', 'Code lock needs a battery'),
      toggle('BarbedWireRemoveOutside', 'Barbed wire can be removed from outside'),
      toggle('CanAttachFlashlights', 'Flashlights on walls'),
      toggle('CanAttachXmaslights', 'Christmas lights on walls'),
      toggle('CanAttachCamonets', 'Camo nets on walls'),
      toggle('CanAttachWallpaper', 'Wallpaper'),
      toggle('CanAttachCarpet', 'Carpets'),
      toggle('CanAttachPlaster', 'Plaster'),
    ],
  },
  {
    title: 'Raiding',
    fields: [
      toggle('DisableDestroy', 'No raiding with tools', 'Bases can then only be raided with explosives, where another mod adds explosive damage.'),
      toggle('RaidOnlyDoors', 'Only doors and gates can be raided'),
      seconds('Tier1RaidTime', 'Tier 1 raid time'),
      seconds('Tier2RaidTime', 'Tier 2 raid time'),
      seconds('Tier3RaidTime', 'Tier 3 raid time'),
      tools('Tier1RaidTools', 'Tier 1 raid tools'),
      tools('Tier2RaidTools', 'Tier 2 raid tools'),
      tools('Tier3RaidTools', 'Tier 3 raid tools'),
      damage('Tier1RaidToolDamage', 'Tier 1 raid tool damage'),
      damage('Tier2RaidToolDamage', 'Tier 2 raid tool damage'),
      damage('Tier3RaidToolDamage', 'Tier 3 raid tool damage'),
    ],
  },
  {
    title: 'Tools',
    fields: [
      tools('BuildTools', 'Build tools'),
      tools('DismantleTools', 'Dismantle tools'),
      damage('BaseBuildToolDamage', 'Build tool damage'),
      damage('BaseDismantleToolDamage', 'Dismantle tool damage'),
    ],
  },
  {
    title: 'Other',
    fields: [
      toggle('SetInfiniteLifetime', 'Built parts never decay', 'Off: they decay like vanilla base building unless a flag refreshes them.'),
      toggle('InventoryToggle', 'Inventory toggle of base parts'),
      seconds('CementMixerTime', 'Cement mixer time', 'How long the mixer takes for one batch.'),
    ],
  },
]);
