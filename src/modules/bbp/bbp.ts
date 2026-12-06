// BaseBuildingPlus: every value of its settings file, BBP_Settings.json. What each does and what
// depends on what is read from BBP's scripts (`BBPConfig` and the actions that read it).
import type { ModCondition, ModField } from '../../shared/types.js';
import type { ModuleDefinition } from '../module.js';
import { modSettings } from '../settings.js';

const key = (name: string) => [`BBP_${name}`];
const toggle = (name: string, label: string, help?: string, when?: ModCondition): ModField => ({ path: key(name), label, kind: 'switch', help, when });
/** BBP takes these as seconds of the action's progress bar (`CAContinuousTime`). */
const seconds = (name: string, label: string, help?: string, when?: ModCondition): ModField => ({
  path: key(name),
  label,
  kind: 'number',
  min: 0,
  max: 86_400,
  step: 1,
  unit: 's',
  help,
  when,
});
const damage = (name: string, label: string, when?: ModCondition): ModField => ({
  path: key(name),
  label,
  kind: 'number',
  min: 0,
  max: 100_000,
  step: 1,
  help: 'Health the tool loses each time.',
  when,
});
const tools = (name: string, label: string, when?: ModCondition): ModField => ({
  path: key(name),
  label,
  kind: 'list',
  items: 'string',
  help: 'Item class names, e.g. Hammer. Subclasses count too.',
  when,
});

/** The raid action's condition returns false while BBP_DisableDestroy is 1, before it looks at anything else. */
const TOOL_RAIDING: ModCondition = {
  path: key('DisableDestroy'),
  equals: [0],
  reason: 'Only with raiding by tools (BBP_DisableDestroy off). Explosives use their own damage values.',
};

const tier = (tier: 1 | 2 | 3) => ({
  title: `Tier ${tier}`,
  file: 'settings',
  fields: [
    seconds(`Tier${tier}RaidTime`, 'Raid time', `How long it takes to break a tier ${tier} part.`, TOOL_RAIDING),
    tools(`Tier${tier}RaidTools`, 'Raid tools', TOOL_RAIDING),
    damage(`Tier${tier}RaidToolDamage`, 'Tool damage', TOOL_RAIDING),
  ],
});

/** A mixer's position (x, height, z) and orientation (yaw, pitch, roll), as BBP writes the vectors */
const coordinate = (vector: 'position' | 'orientation', index: number, label: string, unit?: string): ModField => ({ path: [vector, index], label, kind: 'number', unit });

const SETTINGS = modSettings({
  files: { settings: { path: 'profiles/BaseBuildingPlus/BBP_Settings.json' } },
  pages: [
    {
      id: 'building',
      title: 'Building',
      files: ['settings'],
      sections: [
        {
          title: 'Where',
          file: 'settings',
          fields: [
            toggle('BaseBuildAnywhere', 'Build BBP parts anywhere', 'Off: only inside a territory (the area of a flag).'),
            toggle('FlagBuildAnywhere', 'Build flags anywhere'),
            toggle('TentBuildAnywhere', 'Pitch tents anywhere'),
            toggle('VanillaBuildAnywhere', 'Build vanilla fences and watchtowers anywhere'),
          ],
        },
        {
          title: 'Building & dismantling',
          file: 'settings',
          fields: [
            seconds('BuildTime', 'Build time', 'For each building step.'),
            tools('BuildTools', 'Build tools'),
            damage('BaseBuildToolDamage', 'Build tool damage'),
            toggle('DisableDismantle', 'No dismantling', 'Frames, the first stage of a part, can still be taken down with a dismantle tool.'),
            seconds('DismantleTime', 'Dismantle time', 'For each dismantling step.'),
            tools('DismantleTools', 'Dismantle tools'),
            damage('BaseDismantleToolDamage', 'Dismantle tool damage'),
          ],
        },
        {
          title: 'Placement',
          file: 'settings',
          fields: [
            toggle('AdvancedRotation', 'Advanced rotation'),
            toggle('FloatingPlacement', 'Floating placement', 'Parts can be placed without ground below them.'),
            toggle('CanRaiseAndLowerHologram', 'Raise and lower the placement preview'),
            toggle('HologramHasCollision', 'Placed parts collide at once', 'Placed parts block like built ones from the start.'),
          ],
        },
        {
          title: 'Crafting',
          file: 'settings',
          fields: [
            toggle('CraftWorkbenchRequiresPermit', 'Workbench needs a building permit', 'Crafting the BBP workbench takes a permit item.'),
            toggle('DisableCraftVanillaFence', 'No crafting of vanilla fences'),
            toggle('DisableCraftVanillaWatchtower', 'No crafting of vanilla watchtowers'),
          ],
        },
        {
          title: 'Decay & inventory',
          file: 'settings',
          fields: [
            toggle('SetInfiniteLifetime', 'Built parts never decay', 'Off: they decay like vanilla base building unless a flag refreshes them.'),
            toggle('InventoryToggle', 'Inventory toggle of base parts', 'BBP no longer reads this: players hide base parts in the inventory with a key binding.'),
          ],
        },
      ],
    },
    {
      id: 'attachments',
      title: 'Attachments & locks',
      sections: [
        {
          title: 'Locks & wire',
          file: 'settings',
          fields: [toggle('RequireVanillaCodeLockBattery', 'Code lock needs a battery'), toggle('BarbedWireRemoveOutside', 'Barbed wire can be removed from outside')],
        },
        {
          title: 'On walls',
          file: 'settings',
          fields: [
            toggle('CanAttachFlashlights', 'Flashlights'),
            toggle('CanAttachXmaslights', 'Christmas lights'),
            toggle('CanAttachCamonets', 'Camo nets'),
            toggle('CanAttachWallpaper', 'Wallpaper'),
            toggle('CanAttachCarpet', 'Carpets'),
            toggle('CanAttachPlaster', 'Plaster'),
          ],
        },
      ],
    },
    {
      id: 'raiding',
      title: 'Raiding',
      sections: [
        {
          title: 'Raiding with tools',
          file: 'settings',
          fields: [
            toggle('DisableDestroy', 'No raiding with tools', 'Bases can then only be raided with explosives, where another mod adds explosive damage.'),
            toggle('RaidOnlyDoors', 'Only doors and gates can be raided', undefined, TOOL_RAIDING),
          ],
        },
        tier(1),
        tier(2),
        tier(3),
      ],
    },
    {
      id: 'cement-mixer',
      title: 'Cement mixer',
      sections: [
        {
          title: 'Cement mixer',
          file: 'settings',
          fields: [
            seconds('CementMixerTime', 'Mixing time', 'How long the mixer takes for one batch of cement.'),
            {
              path: key('CementMixerLocations'),
              label: 'Public mixers',
              kind: 'table',
              help: 'BBP places a mixer at each position when the server starts, unless one stands there already. The mixer stays: moving one leaves the old one standing until it is deleted.',
              template: { position: [0, 0, 0], orientation: [0, 0, 0] },
              columns: [
                coordinate('position', 0, 'X'),
                coordinate('position', 2, 'Z'),
                coordinate('position', 1, 'Height'),
                coordinate('orientation', 0, 'Yaw', '°'),
                coordinate('orientation', 1, 'Pitch', '°'),
                coordinate('orientation', 2, 'Roll', '°'),
              ],
            },
          ],
        },
      ],
    },
  ],
});

export const BBP_MODULE: ModuleDefinition = { settings: SETTINGS };
