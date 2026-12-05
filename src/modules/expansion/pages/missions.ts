// Expansion's settings, Airdrops & missions: AirdropSettings, MissionSettings. What each value does is read
// from Expansion's mission module, the airdrop mission and the plane and container entities.
import type { ExpansionPage, FieldOverride } from '../declare.js';

/** `ExpansionMissionModule.StartNewMissions` returns early while missions are off. */
const MISSIONS: FieldOverride['when'] = { path: 'MissionSettings.json:Enabled', equals: [1], reason: 'Only with missions on.' };
/** The marker is made only when `ServerMarkerOnDropLocation` is on (`ExpansionAirdropContainerBase`). */
const MARKER: FieldOverride['when'] = { path: 'ServerMarkerOnDropLocation', equals: [1], reason: 'Only with the map marker on.' };

export const MISSION_PAGES: ExpansionPage[] = [
  {
    id: 'missions',
    title: 'Airdrops & missions',
    file: 'AirdropSettings.json',
    also: [{ file: 'MissionSettings.json', rest: 'Missions file' }],
    sections: [
      {
        title: 'Missions',
        help: 'Missions are the files in the mission’s expansion/missions folder, e.g. the airdrops (Airdrop_*.json).',
        fields: [
          'MissionSettings.json:Enabled',
          'MissionSettings.json:InitialMissionStartDelay',
          'MissionSettings.json:TimeBetweenMissions',
          'MissionSettings.json:MinMissions',
          'MissionSettings.json:MaxMissions',
          'MissionSettings.json:MinPlayersToStartMissions',
        ],
      },
      {
        title: 'Plane',
        help: 'Height and radius apply to drops players call with a supply flare; airdrop missions set their own. Speeds also apply to missions that set none.',
        fields: ['AirdropPlaneClassName', 'HeightIsRelativeToGroundLevel', 'Height', 'DropZoneHeight', 'FollowTerrainFraction', 'Speed', 'DropZoneSpeed', 'DropZoneProximityDistance', 'Radius'],
      },
      { title: 'Containers', fields: ['Containers', 'ItemCount', 'HideCargoWhileParachuteIsDeployed', 'ExplodeAirVehiclesOnCollision'] },
      { title: 'Infected', fields: ['InfectedSpawnRadius', 'InfectedSpawnInterval'] },
      { title: 'Map marker', fields: ['ServerMarkerOnDropLocation', 'Server3DMarkerOnDropLocation', 'ShowAirdropTypeOnMarker'] },
    ],
    rest: 'File',
    fields: {
      m_Version: { label: 'Version' },
      'MissionSettings.json:m_Version': { label: 'Version' },
      'MissionSettings.json:Enabled': { label: 'Missions', help: 'Off: no missions start. Supply flares still call airdrops.' },
      'MissionSettings.json:InitialMissionStartDelay': { label: 'First mission after', help: 'Time after the server start.', unit: 'ms', min: 0, when: MISSIONS },
      'MissionSettings.json:TimeBetweenMissions': { label: 'Time between missions', help: 'Pause after a mission ends before the next one starts.', unit: 'ms', min: 0, when: MISSIONS },
      'MissionSettings.json:MinMissions': { label: 'Fewest at once', help: 'Up to this many run for sure; above it, the more run, the less likely another starts.', min: 0, when: MISSIONS },
      'MissionSettings.json:MaxMissions': { label: 'Most at once', min: 0, when: MISSIONS },
      'MissionSettings.json:MinPlayersToStartMissions': { label: 'Players needed', help: 'Players online before missions start. 0: any.', min: 0, when: MISSIONS },

      AirdropPlaneClassName: { label: 'Plane class', help: 'Empty: Expansion’s animated plane (needs DayZ-Expansion-Licensed), else a simple one.' },
      HeightIsRelativeToGroundLevel: { label: 'Height above ground', help: 'Heights count from the ground (or sea) below the plane. Off: from sea level.' },
      Height: { label: 'Flight height', unit: 'm', min: 0 },
      DropZoneHeight: { label: 'Drop height', help: 'Height the plane descends to near the drop zone.', unit: 'm', min: 0 },
      FollowTerrainFraction: { label: 'Follow terrain', help: 'How closely the plane follows hills, 0 (not at all) to 1.', min: 0, max: 1, step: 0.05 },
      Speed: { label: 'Speed', unit: 'm/s', min: 0 },
      DropZoneSpeed: { label: 'Drop speed', help: 'Speed the plane slows down to near the drop zone.', unit: 'm/s', min: 0 },
      DropZoneProximityDistance: { label: 'Approach distance', help: 'From this distance to the drop zone the plane descends and slows down, and players get the warning.', unit: 'm', min: 0 },
      Radius: { label: 'Drop radius', help: 'How far from the flare the container may land.', unit: 'm', min: 0 },

      Containers: {
        label: 'Containers',
        help: 'Edited as JSON. Per container: Usage (0 missions and flares, 1 missions only, 2 flares only), Weight (how often it is picked), ItemCount, Loot, Infected and InfectedCount, FallSpeed (m/s), ExplodeAirVehiclesOnCollision (-1 uses the setting below).',
      },
      ItemCount: { label: 'Items per container', help: 'For containers whose own ItemCount is 0 or less.', min: 0 },
      HideCargoWhileParachuteIsDeployed: { label: 'Hide loot while falling', help: 'The loot can be taken only after landing.' },
      ExplodeAirVehiclesOnCollision: { label: 'Explode aircraft on hit', help: 'Helicopters and planes hit by a falling container explode.' },

      InfectedSpawnRadius: { label: 'Spawn radius', help: 'Infected of a container spawn this far around it.', unit: 'm', min: 0 },
      InfectedSpawnInterval: { label: 'Spawn interval', help: 'Delay between two infected.', unit: 'ms', min: 0 },

      ServerMarkerOnDropLocation: { label: 'Map marker', help: 'Marks a landed container on everyone’s map.' },
      Server3DMarkerOnDropLocation: { label: '3D marker', help: 'Also show the marker in the world.', when: MARKER },
      ShowAirdropTypeOnMarker: { label: 'Show container type', help: 'The marker names the container, e.g. Medical.', when: MARKER },
    },
  },
];
