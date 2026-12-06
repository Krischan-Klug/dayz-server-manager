// Expansion's settings, Base building: BaseBuildingSettings.
import type { ExpansionPage } from '../declare.js';

const TERRITORIES = { path: 'TerritorySettings.json:EnableTerritories', equals: [true], reason: 'Only with territories on (Raid & territory)' };

export const BASEBUILDING_PAGES: ExpansionPage[] = [
  {
    id: 'basebuilding',
    title: 'Base building',
    file: 'BaseBuildingSettings.json',
    sections: [
      { title: 'Where players build', fields: ['CanBuildAnywhere', 'AllowBuildingWithoutATerritory', 'DeployableOutsideATerritory', 'DeployableInsideAEnemyTerritory'] },
      {
        title: 'Build zones',
        help: 'Areas where building is forbidden, or the only areas where it is allowed.',
        fields: ['ZonesAreNoBuildZones', 'Zones', 'BuildZoneRequiredCustomMessage'],
      },
      { title: 'Crafting', fields: ['CanCraftVanillaBasebuilding', 'CanCraftExpansionBasebuilding', 'CanCraftTerritoryFlagKit'] },
      { title: 'Territory flag', fields: ['SimpleTerritory', 'AutomaticFlagOnCreation', 'GetTerritoryFlagKitAfterBuild', 'DestroyFlagOnDismantle', 'DismantleFlagMode', 'FlagMenuMode'] },
      { title: 'Dismantling', fields: ['DismantleOutsideTerritory', 'DismantleInsideTerritory', 'DismantleAnywhere'] },
      {
        title: 'Code locks',
        fields: ['CodelockAttachMode', 'CodeLockLength', 'CodelockActionsAnywhere', 'RememberCode', 'DoDamageWhenEnterWrongCodeLock', 'DamageWhenEnterWrongCodeLock'],
      },
      { title: 'Storage', fields: ['EnableVirtualStorage', 'VirtualStorageExcludedContainers', 'PreventItemAccessThroughObstructingItems'] },
    ],
    rest: 'File',
    fields: {
      m_Version: { label: 'Version' },
      CanBuildAnywhere: { label: 'Ignore collisions', help: 'Placing and building ignore objects and terrain in the way.' },
      AllowBuildingWithoutATerritory: {
        label: 'Build without a territory',
        help: 'On: players build anywhere except in other players’ territories. Off: only in their own territory, except the items below.',
        when: TERRITORIES,
      },
      DeployableOutsideATerritory: {
        label: 'Placeable outside a territory',
        help: 'Class names; subclasses count too, GardenPlot for garden plots.',
        when: { path: 'AllowBuildingWithoutATerritory', equals: [false], reason: 'Only when building needs a territory' },
      },
      DeployableInsideAEnemyTerritory: { label: 'Placeable in other territories', help: 'Class names; subclasses count too, GardenPlot for garden plots.', when: TERRITORIES },
      ZonesAreNoBuildZones: { label: 'No-build zones', help: 'On: building is forbidden in the zones. Off: building is allowed only in them.' },
      Zones: {
        label: 'Zones',
        help: 'Circles; the distance counts in 3D, so the centre’s height matters on hills.',
        template: { Name: '', Center: [0, 0, 0], Radius: 500, Items: [], IsWhitelist: 0, CustomMessage: '' },
      },
      'Zones[].Name': { label: 'Name', help: 'Shown in the message to the player.' },
      'Zones[].Center': { label: 'Centre', unit: 'm' },
      'Zones[].Radius': { label: 'Radius', unit: 'm', min: 0 },
      'Zones[].Items': { label: 'Items', help: 'Class names; subclasses count too.' },
      'Zones[].IsWhitelist': { label: 'Items allowed', help: 'On: only the items are allowed in the zone. Off: the items are forbidden in it.' },
      'Zones[].CustomMessage': { label: 'Message', help: 'Empty for Expansion’s text.' },
      BuildZoneRequiredCustomMessage: {
        label: 'Outside-zone message',
        help: 'Shown when a player builds outside every build zone. Empty for Expansion’s text.',
        when: { path: 'ZonesAreNoBuildZones', equals: [false], reason: 'Only with build zones' },
      },
      CanCraftVanillaBasebuilding: { label: 'Vanilla fence & watchtower kits' },
      CanCraftExpansionBasebuilding: { label: 'Expansion building kits' },
      CanCraftTerritoryFlagKit: { label: 'Flag kit' },
      SimpleTerritory: { label: 'Flag pole in one step', help: 'Placing a flag kit builds the whole pole at once, and owners dismantle it by hand.' },
      AutomaticFlagOnCreation: { label: 'Flag on new poles', help: 'A finished pole gets a flag right away.' },
      GetTerritoryFlagKitAfterBuild: { label: 'Kit after building', help: 'A new flag kit appears next to a finished pole.' },
      DestroyFlagOnDismantle: {
        label: 'No kit when dismantled',
        help: 'Off: dismantling a flag by hand leaves a flag kit.',
        when: { path: 'GetTerritoryFlagKitAfterBuild', equals: [false], reason: 'Only without a kit after building' },
      },
      DismantleFlagMode: {
        label: 'Who removes flags',
        options: [
          { value: -1, label: 'Territory members, by hand' },
          { value: 0, label: 'Anyone, by hand' },
          { value: 1, label: 'Anyone, with tools' },
        ],
      },
      FlagMenuMode: {
        label: 'Flag menu',
        options: [
          { value: 0, label: 'Off' },
          { value: 1, label: 'On' },
          { value: 2, label: 'On, without choosing a flag' },
        ],
        help: 'The menu at a flag pole to create and manage a territory.',
      },
      DismantleOutsideTerritory: { label: 'Outside territories', help: 'Anyone may dismantle parts that stand outside every territory.' },
      DismantleInsideTerritory: { label: 'In other territories', help: 'Players may dismantle parts in territories they don’t belong to.' },
      DismantleAnywhere: { label: 'From any side', help: 'Off: only from the inner side, as in the base game.' },
      CodelockAttachMode: {
        label: 'Code locks fit on',
        options: [
          { value: 0, label: 'Expansion doors & gates only' },
          { value: 1, label: 'Also fences' },
          { value: 2, label: 'Also fences & tents' },
          { value: 3, label: 'Also tents' },
        ],
      },
      CodeLockLength: { label: 'Code length', min: 1, help: 'Digits of a code.' },
      CodelockActionsAnywhere: { label: 'Lock actions anywhere', help: 'Lock actions work when looking anywhere at the door, not only at the lock.' },
      RememberCode: { label: 'Remember code', help: 'A player who entered the right code once doesn’t need it again.' },
      DoDamageWhenEnterWrongCodeLock: { label: 'Shock on wrong code' },
      DamageWhenEnterWrongCodeLock: {
        label: 'Shock damage',
        min: 0,
        help: 'Health a player loses (out of 100).',
        when: { path: 'DoDamageWhenEnterWrongCodeLock', equals: [true], reason: 'Only with shocks on' },
      },
      EnableVirtualStorage: { label: 'Virtual storage', help: 'Closed containers such as barrels keep their contents in a file until opened.' },
      VirtualStorageExcludedContainers: {
        label: 'Excluded containers',
        help: 'Class names; subclasses count too.',
        when: { path: 'EnableVirtualStorage', equals: [true], reason: 'Only with virtual storage on' },
      },
      PreventItemAccessThroughObstructingItems: { label: 'No access through obstacles', help: 'Not read by this Expansion version.' },
    },
  },
];
