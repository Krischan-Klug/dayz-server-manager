// Expansion's settings, General: GeneralSettings, CoreSettings, MonitoringSettings, SocialMediaSettings.
import type { ExpansionPage, FieldOverride } from '../declare.js';

/** The HUD colours, as the catalogue names them */
const HUD_COLORS: Record<string, string> = {
  StaminaBarColor: 'Stamina full',
  StaminaBarColorHalf: 'Stamina half',
  StaminaBarColorLow: 'Stamina low',
  NotifierDividerColor: 'Notifier divider',
  TemperatureBurningColor: 'Burning',
  TemperatureHotColor: 'Hot',
  TemperatureIdealColor: 'Ideal temperature',
  TemperatureColdColor: 'Cold',
  TemperatureFreezingColor: 'Freezing',
  NotifiersIdealColor: 'Status ideal',
  NotifiersHalfColor: 'Status half',
  NotifiersLowColor: 'Status low',
  ReputationBaseColor: 'Reputation base',
  ReputationMedColor: 'Reputation medium',
  ReputationHighColor: 'Reputation high',
};

const LAMPS_ON: FieldOverride['when'] = { path: 'EnableLamps', equals: [1, 2, 3], reason: 'Only with street lights on' };
const HUD_COLORS_ON: FieldOverride['when'] = { path: 'UseHUDColors', equals: [1], reason: 'Only with custom HUD colours on' };

export const GENERAL_PAGES: ExpansionPage[] = [
  {
    id: 'general',
    title: 'General',
    file: 'GeneralSettings.json',
    also: [
      { file: 'CoreSettings.json', rest: 'Core file' },
      { file: 'MonitoringSettings.json', rest: 'Monitoring file' },
      { file: 'SocialMediaSettings.json', rest: 'News feed file' },
    ],
    sections: [
      {
        title: 'Gameplay',
        fields: [
          'EnableAutoRun',
          'EnableEarPlugs',
          'DisableMagicCrosshair',
          'DisableShootToUnlock',
          'EnableHUDNightvisionOverlay',
          'CoreSettings.json:EnableInventoryCargoTidy',
        ],
      },
      {
        title: 'Death & grave crosses',
        fields: ['UseDeathScreen', 'UseDeathScreenStatistics', 'EnableGravecross', 'EnableAIGravecross', 'GravecrossDeleteBody', 'GravecrossTimeThreshold', 'GravecrossSpawnTimeDelay'],
      },
      { title: 'Street lights', fields: ['EnableLamps', 'LampAmount_OneInX', 'LampSelectionMode', 'EnableGenerators', 'EnableLighthouses'] },
      {
        title: 'Menus & news feed',
        fields: [
          'UseExpansionMainMenuLogo',
          'UseExpansionMainMenuIcons',
          'UseExpansionMainMenuIntroScene',
          'InGameMenuLogoPath',
          'UseNewsFeedInGameMenu',
          'SocialMediaSettings.json:NewsFeedTexts',
          'SocialMediaSettings.json:NewsFeedLinks',
        ],
      },
      { title: 'HUD colours', fields: ['UseHUDColors', 'HUDColors'] },
      { title: 'Map objects', fields: ['Mapping'] },
      { title: 'Server', fields: ['CoreSettings.json:ServerUpdateRateLimit', 'CoreSettings.json:ForceExactCEItemLifetime', 'MonitoringSettings.json:Enabled'] },
    ],
    rest: 'File',
    fields: {
      EnableAutoRun: { label: 'Auto-run', help: 'A key binding that keeps the player running.' },
      EnableEarPlugs: { label: 'Ear plugs', help: 'A key binding that turns the game’s sound down.' },
      DisableMagicCrosshair: { label: 'No magic crosshair', help: 'Shots go where the weapon points, not where the camera looks.' },
      DisableShootToUnlock: { label: 'No shooting locks open', help: 'Shooting a locked door of a building does not open it.' },
      EnableHUDNightvisionOverlay: { label: 'Night vision overlay', help: 'A screen effect while looking through night vision.' },
      'CoreSettings.json:EnableInventoryCargoTidy': { label: 'Tidy button', help: 'A button in the inventory that sorts the cargo of a container.' },

      UseDeathScreen: { label: 'Death screen', help: 'Expansion’s screen after dying in place of the game’s.' },
      UseDeathScreenStatistics: { label: 'Statistics on death screen' },
      EnableGravecross: { label: 'Grave crosses', help: 'A cross where a player died, holding what the player carried.' },
      EnableAIGravecross: { label: 'Grave crosses for AI' },
      GravecrossDeleteBody: { label: 'Remove the body', help: 'The body disappears when the cross appears.' },
      GravecrossTimeThreshold: {
        label: 'Short-lived cross below',
        unit: 's',
        min: 0,
        help: 'A player who survived less play time than this gets a cross that disappears sooner.',
      },
      GravecrossSpawnTimeDelay: { label: 'Delay', unit: 's', min: 0, help: 'Time from death until the cross appears.' },

      EnableLamps: {
        label: 'Street lights',
        options: [
          { value: 0, label: 'Off' },
          { value: 1, label: 'Need a generator' },
          { value: 2, label: 'Always on' },
          { value: 3, label: 'Always on, everywhere' },
        ],
        help: 'Lights of street lamps and buildings at night. Without “everywhere” a lamp lights only within 500 m of a running generator.',
      },
      LampAmount_OneInX: { label: 'One lamp in', min: 1, help: 'Only one of this many lamps gives light, to save performance. 1 lights them all.', when: LAMPS_ON },
      LampSelectionMode: {
        label: 'Which lamps light',
        options: [
          { value: 'FARTHEST', label: 'Spread evenly' },
          { value: 'FARTHEST_RANDOM', label: 'Spread, with chance' },
          { value: 'RANDOM', label: 'Random' },
        ],
        help: 'How the lamps that light are chosen.',
        when: LAMPS_ON,
      },
      EnableGenerators: { label: 'Generators', help: 'Expansion’s current scripts don’t read this.' },
      EnableLighthouses: { label: 'Lighthouse lights' },

      UseExpansionMainMenuLogo: { label: 'Expansion logo in main menu' },
      UseExpansionMainMenuIcons: { label: 'Expansion icons in main menu' },
      UseExpansionMainMenuIntroScene: { label: 'Expansion intro scene' },
      InGameMenuLogoPath: { label: 'Pause menu logo', help: 'An image path or an image set entry. Empty: the game’s logo.' },
      UseNewsFeedInGameMenu: { label: 'News feed in pause menu' },
      'SocialMediaSettings.json:NewsFeedTexts': {
        label: 'News texts',
        when: { path: 'GeneralSettings.json:UseNewsFeedInGameMenu', equals: [1], reason: 'Only with the news feed on' },
      },
      'SocialMediaSettings.json:NewsFeedTexts[].m_Title': { label: 'Title' },
      'SocialMediaSettings.json:NewsFeedTexts[].m_Text': { label: 'Text' },
      'SocialMediaSettings.json:NewsFeedLinks': {
        label: 'News links',
        when: { path: 'GeneralSettings.json:UseNewsFeedInGameMenu', equals: [1], reason: 'Only with the news feed on' },
      },
      'SocialMediaSettings.json:NewsFeedLinks[].m_Label': { label: 'Label' },
      'SocialMediaSettings.json:NewsFeedLinks[].m_Icon': { label: 'Icon', help: 'An image set entry, e.g. set:expansion_iconset image:icon_discord.' },
      'SocialMediaSettings.json:NewsFeedLinks[].m_URL': { label: 'Address' },

      UseHUDColors: { label: 'Custom HUD colours', help: 'Colours of the stamina bar and the status icons.' },
      HUDColors: { label: 'Colours', when: HUD_COLORS_ON },
      ...Object.fromEntries(Object.entries(HUD_COLORS).map(([name, label]) => [`HUDColors.${name}`, { label }])),

      Mapping: { label: 'Extra objects', help: 'Objects Expansion adds to the map itself.' },
      'Mapping.UseCustomMappingModule': { label: 'Expansion’s mapping', help: 'Loads the mapping files Expansion ships for the map, named below.' },
      'Mapping.Mapping': {
        label: 'Mapping files',
        help: 'Names of Expansion’s mapping files for this map, without extension.',
        when: { path: 'Mapping.UseCustomMappingModule', equals: [1], reason: 'Only with Expansion’s mapping on' },
      },
      'Mapping.BuildingInteriors': { label: 'Building interiors', help: 'Furniture in the buildings listed below.' },
      'Mapping.Interiors': {
        label: 'Buildings with interiors',
        help: 'Building class names.',
        when: { path: 'Mapping.BuildingInteriors', equals: [1], reason: 'Only with building interiors on' },
      },
      'Mapping.BuildingIvys': {
        label: 'Ivy on buildings',
        options: [
          { value: 0, label: 'Off' },
          { value: 1, label: 'Set places (Chernarus)' },
          { value: 2, label: 'Everywhere' },
        ],
      },

      'CoreSettings.json:ServerUpdateRateLimit': {
        label: 'Script update limit',
        unit: '/s',
        min: 0,
        help: 'Caps how often per second the server runs its scripts. 0: no cap. Values below 40 are ignored.',
      },
      'CoreSettings.json:ForceExactCEItemLifetime': {
        label: 'Exact item lifetimes',
        help: 'Items disappear exactly when their lifetime ends, not spread out over time as the game does. Can cost server performance.',
      },
      'MonitoringSettings.json:Enabled': { label: 'Live player stats', help: 'The stats in the book’s status tab update while it is open.' },
    },
  },
];
