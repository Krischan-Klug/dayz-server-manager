// Expansion's settings, Raid & territory: RaidSettings, TerritorySettings, DamageSystemSettings.
import type { ExpansionPage } from '../declare.js';

const SAFES = { path: 'CanRaidSafes', equals: [true], reason: 'Only with raiding safes on' };
const WIRE = { path: 'CanRaidBarbedWire', equals: [true], reason: 'Only with cutting barbed wire on' };
const CONTAINERS = { path: 'CanRaidLocksOnContainers', equals: [true], reason: 'Only with raiding container locks on' };
const DAMAGE_SYSTEM = { path: 'Enabled', equals: [true], reason: 'Only with the explosion system on' };

const TOOLS = 'Item class names; subclasses count too.';
const TIME = 'For the whole raid, split into the steps. 0 turns this raid off.';
const STEPS = 'The raid runs in this many steps of equal length.';
const WEAR = 'Of the tool’s health, over the whole raid. 100 ruins it.';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export const RAID_PAGES: ExpansionPage[] = [
  {
    id: 'raid',
    title: 'Raid & territory',
    file: 'RaidSettings.json',
    also: [
      { file: 'TerritorySettings.json', rest: 'Territory file' },
      { file: 'DamageSystemSettings.json', rest: 'Explosion system file' },
    ],
    sections: [
      {
        title: 'Raid times',
        help: 'With no times listed, raiding works around the clock. Times follow the server’s clock and time zone.',
        fields: ['Schedule'],
      },
      {
        title: 'Base damage',
        fields: ['BaseBuildingRaidMode', 'ExplosionTime', 'ExplosionDamageMultiplier', 'ProjectileDamageMultiplier', 'EnableExplosiveWhitelist', 'ExplosiveDamageWhitelist'],
      },
      {
        title: 'Safes',
        fields: [
          'CanRaidSafes',
          'SafeRaidUseSchedule',
          'SafeExplosionDamageMultiplier',
          'SafeProjectileDamageMultiplier',
          'SafeRaidTools',
          'SafeRaidToolTimeSeconds',
          'SafeRaidToolCycles',
          'SafeRaidToolDamagePercent',
        ],
      },
      { title: 'Barbed wire', fields: ['CanRaidBarbedWire', 'BarbedWireRaidTools', 'BarbedWireRaidToolTimeSeconds', 'BarbedWireRaidToolCycles', 'BarbedWireRaidToolDamagePercent'] },
      {
        title: 'Locks on doors, fences & tents',
        fields: [
          'CanRaidLocksOnWalls',
          'CanRaidLocksOnFences',
          'CanRaidLocksOnTents',
          'LockRaidTools',
          'LockOnWallRaidToolTimeSeconds',
          'LockOnFenceRaidToolTimeSeconds',
          'LockOnTentRaidToolTimeSeconds',
          'LockRaidToolCycles',
          'LockRaidToolDamagePercent',
        ],
      },
      {
        title: 'Locks on containers',
        fields: [
          'CanRaidLocksOnContainers',
          'LockOnContainerRaidUseSchedule',
          'LockOnContainerRaidTools',
          'LockOnContainerRaidToolTimeSeconds',
          'LockOnContainerRaidToolCycles',
          'LockOnContainerRaidToolDamagePercent',
        ],
      },
      {
        title: 'Explosion system',
        help: 'Expansion’s own explosion damage for the listed objects.',
        fields: ['Enabled', 'CheckForBlockingObjects', 'ExplosionTargets', 'ExplosiveProjectiles'].map((name) => `DamageSystemSettings.json:${name}`),
      },
      {
        title: 'Territories',
        fields: [
          'EnableTerritories',
          'TerritorySize',
          'TerritoryPerimeterSize',
          'MaxTerritoryPerPlayer',
          'MaxMembersInTerritory',
          'AuthenticateCodeLockIfTerritoryMember',
          'MaxCodeLocksOnBBPerTerritory',
          'MaxCodeLocksOnItemsPerTerritory',
        ].map((name) => `TerritorySettings.json:${name}`),
      },
      {
        title: 'Territory invites',
        fields: ['TerritoryInviteAcceptRadius', 'InviteCooldown', 'OnlyInviteGroupMember', 'UseWholeMapForInviteList'].map((name) => `TerritorySettings.json:${name}`),
      },
    ],
    rest: 'Raid file',
    fields: {
      m_Version: { label: 'Version' },
      'TerritorySettings.json:m_Version': { label: 'Version' },
      'DamageSystemSettings.json:m_Version': { label: 'Version' },
      Schedule: { label: 'Raid times', template: { Weekday: 'Saturday', StartHour: 18, StartMinute: 0, DurationMinutes: 240 } },
      'Schedule[].Weekday': { label: 'Day', options: [{ value: '', label: 'Every day' }, ...WEEKDAYS.map((day) => ({ value: day, label: day }))] },
      'Schedule[].StartHour': { label: 'Start hour', min: 0, max: 23 },
      'Schedule[].StartMinute': { label: 'Start minute', min: 0, max: 59 },
      'Schedule[].DurationMinutes': { label: 'Duration', unit: 'min', min: 0, max: 1440, help: 'Within the day: start plus duration may not pass midnight.' },
      BaseBuildingRaidMode: {
        label: 'What takes damage',
        options: [
          { value: 0, label: 'Every base part' },
          { value: 1, label: 'Doors & gates' },
          { value: 2, label: 'Doors, gates & windows' },
          { value: 3, label: 'Doors, gates, windows & walls' },
        ],
        help: 'Of Expansion parts and vanilla fences and watchtowers.',
      },
      ExplosionTime: { label: 'Explosive timer', unit: 's', min: 0, help: 'Time from arming Expansion’s explosives to the blast.' },
      ExplosionDamageMultiplier: { label: 'Explosion damage', min: 0, help: 'Factor on explosion damage to base parts; 0 means none.' },
      ProjectileDamageMultiplier: { label: 'Bullet damage', min: 0, help: 'Factor on bullet damage to base parts; 0 means none.' },
      EnableExplosiveWhitelist: { label: 'Only listed explosives', help: 'Only the explosions listed below damage bases.' },
      ExplosiveDamageWhitelist: {
        label: 'Allowed explosions',
        help: 'Class names of the explosion, e.g. Expansion_C4_Explosion; subclasses count too.',
        when: { path: 'EnableExplosiveWhitelist', equals: [true], reason: 'Only with only listed explosives on' },
      },
      CanRaidSafes: { label: 'Raid safes', help: 'Off: safes can neither be cracked with tools nor destroyed.' },
      SafeRaidUseSchedule: { label: 'Only at raid times', help: 'Off: tools crack safes at any time.', when: SAFES },
      SafeExplosionDamageMultiplier: { label: 'Explosion damage', min: 0, help: 'Factor on explosion damage to safes; 0 means none.' },
      SafeProjectileDamageMultiplier: { label: 'Bullet damage', min: 0, help: 'Factor on bullet damage to safes; 0 means none.' },
      SafeRaidTools: { label: 'Tools', help: TOOLS, when: SAFES },
      SafeRaidToolTimeSeconds: { label: 'Time', unit: 's', min: 0, help: TIME, when: SAFES },
      SafeRaidToolCycles: { label: 'Steps', help: STEPS, when: SAFES },
      SafeRaidToolDamagePercent: { label: 'Tool wear', unit: '%', min: 0, max: 100, help: WEAR, when: SAFES },
      CanRaidBarbedWire: { label: 'Cut barbed wire', help: 'Only at raid times.' },
      BarbedWireRaidTools: { label: 'Tools', help: TOOLS, when: WIRE },
      BarbedWireRaidToolTimeSeconds: { label: 'Time', unit: 's', min: 0, help: TIME, when: WIRE },
      BarbedWireRaidToolCycles: { label: 'Steps', help: STEPS, when: WIRE },
      BarbedWireRaidToolDamagePercent: { label: 'Tool wear', unit: '%', min: 0, max: 100, help: WEAR, when: WIRE },
      CanRaidLocksOnWalls: {
        label: 'On Expansion walls',
        options: [
          { value: 0, label: 'Off' },
          { value: 1, label: 'Doors & gates' },
          { value: 2, label: 'Doors only' },
          { value: 3, label: 'Gates only' },
        ],
        help: 'Breaking code locks with tools, only at raid times; the same for the two below.',
      },
      CanRaidLocksOnFences: { label: 'On fences' },
      CanRaidLocksOnTents: { label: 'On tents' },
      LockRaidTools: { label: 'Tools', help: TOOLS },
      LockOnWallRaidToolTimeSeconds: {
        label: 'Time on walls',
        unit: 's',
        min: 0,
        help: TIME,
        when: { path: 'CanRaidLocksOnWalls', equals: [1, 2, 3], reason: 'Only with locks on walls raidable' },
      },
      LockOnFenceRaidToolTimeSeconds: { label: 'Time on fences', unit: 's', min: 0, help: TIME, when: { path: 'CanRaidLocksOnFences', equals: [true], reason: 'Only with locks on fences raidable' } },
      LockOnTentRaidToolTimeSeconds: { label: 'Time on tents', unit: 's', min: 0, help: TIME, when: { path: 'CanRaidLocksOnTents', equals: [true], reason: 'Only with locks on tents raidable' } },
      LockRaidToolCycles: { label: 'Steps', help: STEPS },
      LockRaidToolDamagePercent: { label: 'Tool wear', unit: '%', min: 0, max: 100, help: WEAR },
      CanRaidLocksOnContainers: { label: 'Raid container locks', help: 'Breaking code locks on containers such as barrels and crates with tools.' },
      LockOnContainerRaidUseSchedule: { label: 'Only at raid times', when: CONTAINERS },
      LockOnContainerRaidTools: { label: 'Tools', help: TOOLS, when: CONTAINERS },
      LockOnContainerRaidToolTimeSeconds: { label: 'Time', unit: 's', min: 0, help: TIME, when: CONTAINERS },
      LockOnContainerRaidToolCycles: { label: 'Steps', help: STEPS, when: CONTAINERS },
      LockOnContainerRaidToolDamagePercent: { label: 'Tool wear', unit: '%', min: 0, max: 100, help: WEAR, when: CONTAINERS },
      'DamageSystemSettings.json:Enabled': { label: 'Explosion system' },
      'DamageSystemSettings.json:CheckForBlockingObjects': { label: 'Walls block blasts', help: 'Objects between the blast and a target shield it.', when: DAMAGE_SYSTEM },
      'DamageSystemSettings.json:ExplosionTargets': { label: 'Targets', help: 'Class names; subclasses count too.', when: DAMAGE_SYSTEM },
      'DamageSystemSettings.json:ExplosiveProjectiles': {
        label: 'Exploding projectiles',
        help: 'Bullet ammo name to the explosion it sets off on impact, e.g. "Bullet_40mm_Explosive": "Explosion_40mm_Ammo".',
        when: DAMAGE_SYSTEM,
      },
      'TerritorySettings.json:EnableTerritories': { label: 'Territories', help: 'A flag pole claims the area around it for its members.' },
      'TerritorySettings.json:TerritorySize': { label: 'Radius', unit: 'm', min: 0 },
      'TerritorySettings.json:TerritoryPerimeterSize': { label: 'Perimeter', unit: 'm', min: 0, help: 'A ring beyond the radius (plus 5 m) where nobody else may place a flag.' },
      'TerritorySettings.json:MaxTerritoryPerPlayer': { label: 'Territories per player', help: '0 or less: no limit.' },
      'TerritorySettings.json:MaxMembersInTerritory': { label: 'Members per territory', help: '0 or less: no limit.' },
      'TerritorySettings.json:AuthenticateCodeLockIfTerritoryMember': { label: 'Members open locks', help: 'Members open code locks in their territory without the code.' },
      'TerritorySettings.json:MaxCodeLocksOnBBPerTerritory': { label: 'Code locks on base parts', min: -1, help: 'Per territory; -1: no limit.' },
      'TerritorySettings.json:MaxCodeLocksOnItemsPerTerritory': { label: 'Code locks on items', min: -1, help: 'Per territory, on containers, tents and the like; -1: no limit.' },
      'TerritorySettings.json:TerritoryInviteAcceptRadius': { label: 'Accept radius', unit: 'm', min: 0, help: 'How near the flag a player has to be to accept an invite.' },
      'TerritorySettings.json:InviteCooldown': { label: 'Rejoin cooldown', unit: 's', min: 0, help: 'How long after leaving a territory a player has to wait before joining one again.' },
      'TerritorySettings.json:OnlyInviteGroupMember': { label: 'Only party members', help: 'Only members of the owner’s party can be invited.' },
      'TerritorySettings.json:UseWholeMapForInviteList': { label: 'Whole map in invite list', help: 'Expansion only shows it in the book’s server info.' },
    },
  },
];
