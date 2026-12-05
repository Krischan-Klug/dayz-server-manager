// Expansion's settings, AI: AISettings, AIPatrolSettings, AILocationSettings. What each value does is read
// from Expansion's AI scripts (`eAIBase`, `eAIDynamicPatrol`, `eAIGroup`).
import type { ExpansionPage, FieldOverride } from '../declare.js';

const PATROLS = 'AIPatrolSettings.json';
const LOCATIONS = 'AILocationSettings.json';

/** `ExpansionZombieFightLogic` exists only with the handler on (`ZombieBase` constructor). */
const ZOMBIE_HANDLER: FieldOverride['when'] = { path: 'EnableZombieVehicleAttackHandler', equals: [1], reason: 'Only with the vehicle attack handler on.' };

/** Defaults of the patrols, for a patrol that leaves the value at -1 (or 0); -1 here takes the value of the AI settings. */
const DEFAULTS: Record<string, FieldOverride> = {
  FormationScale: { label: 'Formation spacing', help: 'Distance between AI in a formation, as a factor. -1: as in the AI settings.' },
  DespawnTime: { label: 'Despawn time', help: 'How long all players must stay beyond the despawn radius before the patrol is removed.', unit: 's' },
  RespawnTime: { label: 'Respawn time', help: 'Time before a killed patrol comes back. -1: never.', unit: 's' },
  MinDistRadius: { label: 'Spawn distance, min', help: 'No spawn while a player is closer than this.', unit: 'm' },
  MaxDistRadius: { label: 'Spawn distance, max', help: 'The patrol spawns when a player comes this close.', unit: 'm' },
  DespawnRadius: { label: 'Despawn radius', help: 'The despawn time runs while all players are farther away.', unit: 'm' },
  AccuracyMin: { label: 'Accuracy, min', help: '0 to 1. -1: as in the AI settings.', max: 1 },
  AccuracyMax: { label: 'Accuracy, max', help: '0 to 1. -1: as in the AI settings.', max: 1 },
  ThreatDistanceLimit: { label: 'Threat distance', help: '-1: as in the AI settings.', unit: 'm' },
  NoiseInvestigationDistanceLimit: { label: 'Noise distance', help: '-1: as in the AI settings.', unit: 'm' },
  MaxFlankingDistance: { label: 'Flanking distance', help: '-1: as in the AI settings.', unit: 'm' },
  EnableFlankingOutsideCombat: {
    label: 'Flank outside combat',
    // eAIDynamicPatrol and eAIBase.eAI_SetEnableFlankingOutsideCombat: above 0 is on, else the AI settings decide.
    options: [
      { value: -1, label: 'As in the AI settings' },
      { value: 0, label: 'As in the AI settings (0)' },
      { value: 1, label: 'Yes' },
    ],
  },
  DamageMultiplier: { label: 'Damage dealt', help: 'Factor, 1 is normal. -1: as in the AI settings.' },
  DamageReceivedMultiplier: { label: 'Damage taken', help: 'Factor, 1 is normal. -1: as in the AI settings.' },
  ShoryukenChance: { label: 'Uppercut chance', help: '0 to 1.', max: 1 },
  ShoryukenDamageMultiplier: { label: 'Uppercut damage', help: 'Factor.' },
};

export const AI_PAGES: ExpansionPage[] = [
  {
    id: 'ai',
    title: 'AI',
    file: 'AISettings.json',
    also: [
      { file: PATROLS, rest: 'Patrol file' },
      { file: LOCATIONS, rest: 'Location file' },
    ],
    sections: [
      {
        title: 'Combat',
        help: 'For all AI; patrols may set their own values.',
        fields: [
          'AccuracyMin',
          'AccuracyMax',
          'ThreatDistanceLimit',
          'NoiseInvestigationDistanceLimit',
          'MaxFlankingDistance',
          'EnableFlankingOutsideCombat',
          'DamageMultiplier',
          'DamageReceivedMultiplier',
          'SniperProneDistanceThreshold',
          'ShoryukenChance',
          'ShoryukenDamageMultiplier',
        ],
      },
      {
        title: 'Friendly AI & guards',
        fields: ['AggressionTimeout', 'GuardAggressionTimeout', 'CanRecruitFriendly', 'CanRecruitGuards', 'MaxRecruitableAI', 'PlayerFactions'],
      },
      { title: 'Behaviour', fields: ['Vaulting', 'PreventClimb', 'FormationScale', 'LightingConfigMinNightVisibilityMeters', 'Manners', 'MemeLevel'] },
      { title: 'Infected', fields: ['EnableZombieVehicleAttackHandler', 'EnableZombieVehicleAttackPhysics'] },
      { title: 'Admins & logs', fields: ['Admins', 'LogAIHitBy', 'LogAIKilled'] },
      { title: 'Network', fields: ['OverrideClientWeaponFiring', 'RecreateWeaponNetworkRepresentation'] },
      { title: 'Patrols', fields: [`${PATROLS}:Enabled`, `${PATROLS}:Patrols`, `${PATROLS}:LoadBalancingCategories`] },
      {
        title: 'Patrol defaults',
        help: 'For patrols that leave a value at -1.',
        fields: Object.keys(DEFAULTS).map((name) => `${PATROLS}:${name}`),
      },
      {
        title: 'Roaming',
        help: 'Places patrols with roaming behaviour walk to. Expansion fills the list from the map when it is empty.',
        fields: [`${LOCATIONS}:RoamingLocations`, `${LOCATIONS}:ExcludedRoamingBuildings`],
      },
      { title: 'No-go areas', help: 'Areas AI avoid, like gas zones, and where no roaming place is made.', fields: [`${LOCATIONS}:NoGoAreas`] },
    ],
    rest: 'File',
    fields: {
      m_Version: { label: 'Version' },
      [`${PATROLS}:m_Version`]: { label: 'Version' },
      [`${LOCATIONS}:m_Version`]: { label: 'Version' },

      AccuracyMin: { label: 'Accuracy, min', help: '0 to 1, against players and AI.', min: 0, max: 1, step: 0.05 },
      AccuracyMax: { label: 'Accuracy, max', help: '0 to 1, against players and AI.', min: 0, max: 1, step: 0.05 },
      ThreatDistanceLimit: { label: 'Threat distance', help: 'AI ignore threats farther away.', unit: 'm', min: 0 },
      NoiseInvestigationDistanceLimit: { label: 'Noise distance', help: 'AI check out noises up to this distance.', unit: 'm', min: 0 },
      MaxFlankingDistance: { label: 'Flanking distance', help: 'How far AI go round to flank a target.', unit: 'm', min: 0 },
      EnableFlankingOutsideCombat: { label: 'Flank outside combat', help: 'AI also flank when their group is not in combat.' },
      DamageMultiplier: { label: 'Damage dealt', help: 'Factor, 1 is normal.', min: 0 },
      DamageReceivedMultiplier: { label: 'Damage taken', help: 'Factor, 1 is normal.', min: 0 },
      SniperProneDistanceThreshold: { label: 'Prone sniping from', help: 'AI with a long-range scope lie down for targets farther away. 0: never.', unit: 'm', min: 0 },
      ShoryukenChance: { label: 'Uppercut chance', help: 'Chance from 0 to 1 that an unarmed heavy punch of an AI becomes an uppercut.', min: 0, max: 1 },
      ShoryukenDamageMultiplier: { label: 'Uppercut damage', help: 'Factor on the damage of the uppercut.', min: 0 },

      AggressionTimeout: { label: 'Hostile after aiming', help: 'How long friendly AI stay hostile to a player after a hostile act.', unit: 's', min: 0 },
      GuardAggressionTimeout: { label: 'Guards hostile for', help: 'How long guards stay hostile to a player after a hostile act; less the farther away.', unit: 's', min: 0 },
      CanRecruitFriendly: { label: 'Recruit friendly AI', help: 'Players can take friendly AI into their group.' },
      CanRecruitGuards: { label: 'Recruit guards' },
      MaxRecruitableAI: { label: 'Recruits per group', min: 0 },
      PlayerFactions: { label: 'Player factions', help: 'Players join one of these factions at random when they connect, e.g. West. Empty: none.' },

      Vaulting: { label: 'Vaulting', help: 'AI climb over fences and walls.' },
      PreventClimb: { label: 'No climbing on', help: 'Building class names AI never climb on, added to Expansion’s own list. A name ending in $ must match the end.' },
      FormationScale: { label: 'Formation spacing', help: 'Distance between AI in a formation, as a factor.', min: 0 },
      LightingConfigMinNightVisibilityMeters: {
        label: 'Night visibility',
        help: 'How far AI see at least at night, in metres, by the lighting of cfggameplay.json (0 bright, 1 dark nights).',
      },
      Manners: { label: 'Manners', help: 'AI do not taunt or dance after a fight.' },
      MemeLevel: { label: 'Meme level', help: 'Joke behaviour of AI. 0: off.', min: 0 },

      EnableZombieVehicleAttackHandler: { label: 'Attack vehicles', help: 'Infected also attack vehicles.' },
      EnableZombieVehicleAttackPhysics: { label: 'Push vehicles', help: 'Hits of infected push the vehicle.', when: ZOMBIE_HANDLER },

      Admins: { label: 'Admins', help: 'Steam IDs (17 digits) of players who get the admin options of the AI command menu.' },
      LogAIHitBy: { label: 'Log hits', help: 'Hits on AI by players go to the admin log.' },
      LogAIKilled: { label: 'Log kills', help: 'AI killed by players go to the admin log.' },

      OverrideClientWeaponFiring: { label: 'Fix AI shots on clients', help: 'Workaround: AI shots are shown on players’ games reliably. Keep on.' },
      RecreateWeaponNetworkRepresentation: { label: 'Repair AI weapons', help: 'Workaround: rebuilds an AI weapon a player’s game lost. Keep on.' },

      [`${PATROLS}:Enabled`]: { label: 'Spawn patrols', help: 'Off: no patrols at all, also none at buildings, wrecks and airdrops. Quest AI still spawns.' },
      [`${PATROLS}:Patrols`]: {
        label: 'Patrols',
        help: 'Edited as JSON: patrols on fixed waypoints, and with ObjectClassName patrols at objects such as wrecks, gas zones or airdrop containers.',
      },
      [`${PATROLS}:LoadBalancingCategories`]: {
        label: 'Limits by player count',
        help: 'Edited as JSON: per category, how many patrols may be out at once (MaxPatrols, -1 no limit) for a number of players online (MinPlayers to MaxPlayers).',
      },
      ...Object.fromEntries(Object.entries(DEFAULTS).map(([name, override]) => [`${PATROLS}:${name}`, override])),

      [`${LOCATIONS}:RoamingLocations`]: {
        label: 'Places',
        template: { Name: '', Position: [0, 0, 0], Radius: 200, Type: 'Village', Enabled: 1 },
      },
      [`${LOCATIONS}:RoamingLocations[].Name`]: { label: 'Name' },
      [`${LOCATIONS}:RoamingLocations[].Position`]: { label: 'Position' },
      [`${LOCATIONS}:RoamingLocations[].Radius`]: { label: 'Radius', help: 'Area searched for a destination; Expansion uses 200 to 400 m of it.', unit: 'm', min: 0 },
      [`${LOCATIONS}:RoamingLocations[].Type`]: { label: 'Type', help: 'The kind of place on the map, e.g. Village, City, Hill.' },
      [`${LOCATIONS}:RoamingLocations[].Enabled`]: { label: 'Used' },
      [`${LOCATIONS}:ExcludedRoamingBuildings`]: { label: 'Excluded buildings', help: 'Building class names (or their start) roaming AI do not search.' },

      [`${LOCATIONS}:NoGoAreas`]: { label: 'Areas', template: { Name: '', Position: [0, 0, 0], Radius: 100, Height: 100 } },
      [`${LOCATIONS}:NoGoAreas[].Name`]: { label: 'Name' },
      [`${LOCATIONS}:NoGoAreas[].Position`]: { label: 'Position' },
      [`${LOCATIONS}:NoGoAreas[].Radius`]: { label: 'Radius', unit: 'm', min: 0 },
      [`${LOCATIONS}:NoGoAreas[].Height`]: { label: 'Height', help: 'Upward from the position.', unit: 'm', min: 0 },
    },
  },
];
