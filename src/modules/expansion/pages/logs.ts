// Expansion's settings, Logs: LogsSettings (its Chat key is on the Chat page).
import type { ExpansionPage } from '../declare.js';

export const LOG_PAGES: ExpansionPage[] = [
  {
    id: 'logs',
    title: 'Logs',
    help: 'What Expansion writes to its log. Without either output below it writes its own files in profiles/ExpansionMod/Logs.',
    file: 'LogsSettings.json',
    sections: [
      { title: 'Output', fields: ['LogToADM', 'LogToScripts'] },
      { title: 'Players', fields: ['Killfeed', 'SpawnSelection', 'Party', 'Territory', 'Safezone', 'Hardline', 'Quests'] },
      {
        title: 'Vehicles',
        fields: [
          'VehicleEnter',
          'VehicleLeave',
          'VehicleEngine',
          'VehicleCarKey',
          'VehicleLockPicking',
          'VehicleTowing',
          'VehicleAttachments',
          'VehicleDestroyed',
          'VehicleDeleted',
          'VehicleCover',
          'Garage',
          'EntityStorage',
        ],
      },
      { title: 'Bases & raiding', fields: ['BaseBuildingRaiding', 'CodeLockRaiding', 'ExplosionDamageSystem'] },
      { title: 'Trade', fields: ['Market', 'ATM'] },
      { title: 'AI, missions & admins', fields: ['AIGeneral', 'AIPatrol', 'AIObjectPatrol', 'MissionAirdrop', 'AdminTools'] },
    ],
    rest: 'File',
    fields: {
      LogToADM: { label: 'Write to admin log', help: 'Into the server’s admin log in place of Expansion’s own files. Chat goes to the admin log anyway (Chat & notifications).' },
      LogToScripts: { label: 'Write to script log', help: 'Into the server’s script log in place of Expansion’s own files.' },

      Killfeed: { label: 'Deaths', help: 'Who killed whom, as in the kill feed.' },
      SpawnSelection: { label: 'Spawns' },
      Party: { label: 'Parties', help: 'Creating parties and invites.' },
      Territory: { label: 'Territories', help: 'Creating and removing territories, invites.' },
      Safezone: { label: 'Safe zones', help: 'Entering and leaving.' },
      Hardline: { label: 'Reputation' },
      Quests: { label: 'Quests' },

      VehicleEnter: { label: 'Getting in' },
      VehicleLeave: { label: 'Getting out' },
      VehicleEngine: { label: 'Engine on & off' },
      VehicleCarKey: { label: 'Car keys', help: 'Pairing keys, locking and unlocking.' },
      VehicleLockPicking: { label: 'Lock picking' },
      VehicleTowing: { label: 'Towing' },
      VehicleAttachments: { label: 'Parts' },
      VehicleDestroyed: { label: 'Destroyed' },
      VehicleDeleted: { label: 'Deleted' },
      VehicleCover: { label: 'Covers' },
      Garage: { label: 'Garage' },
      EntityStorage: { label: 'Unpacking', help: 'Restoring something Expansion stored, such as a vehicle under a cover.' },

      BaseBuildingRaiding: { label: 'Raids', help: 'Damage to Expansion base parts and safes.' },
      CodeLockRaiding: { label: 'Code lock guesses', help: 'Wrong codes entered on locks.' },
      ExplosionDamageSystem: { label: 'Explosion damage' },

      Market: { label: 'Trader' },
      ATM: { label: 'ATM' },

      AIGeneral: { label: 'AI' },
      AIPatrol: { label: 'AI patrols' },
      AIObjectPatrol: { label: 'AI object patrols', help: 'Patrols around objects such as airdrops and crash sites.' },
      MissionAirdrop: { label: 'Airdrops' },
      AdminTools: { label: 'Admin tools', help: 'Use of the admin hammer and admin car key.' },
    },
  },
];
