// Expansion's settings, Safe zones: SafeZoneSettings.
import type { ExpansionPage } from '../declare.js';

const ZONES = { path: 'Enabled', equals: [true], reason: 'Only with safe zones on' };

export const SAFEZONE_PAGES: ExpansionPage[] = [
  {
    id: 'safezones',
    title: 'Safe zones',
    file: 'SafeZoneSettings.json',
    sections: [
      { title: 'Zones', fields: ['Enabled', 'CircleZones', 'CylinderZones', 'PolygonZones'] },
      { title: 'Inside a zone', fields: ['DisableVehicleDamageInSafeZone', 'DisablePlayerCollision'] },
      { title: 'Cleanup', fields: ['EnableForceSZCleanup', 'ItemLifetimeInSafeZone', 'EnableForceSZCleanupVehicles', 'VehicleLifetimeInSafeZone', 'ForceSZCleanup_ExcludedItems'] },
      { title: 'Performance', fields: ['FrameRateCheckSafeZoneInMs', 'ActorsPerTick'] },
    ],
    rest: 'File',
    fields: {
      m_Version: { label: 'Version' },
      Enabled: { label: 'Safe zones', help: 'No damage to players, zombies and dangerous animals die, no building.' },
      CircleZones: {
        label: 'Circles',
        help: 'From the ground to the sky; the centre’s height doesn’t count.',
        when: ZONES,
        template: { Center: [0, 0, 0], Radius: 100 },
      },
      'CircleZones[].Center': { label: 'Centre', unit: 'm' },
      'CircleZones[].Radius': { label: 'Radius', unit: 'm', min: 0 },
      CylinderZones: {
        label: 'Cylinders',
        help: 'Circles that reach from the centre’s height up by the given height.',
        when: ZONES,
        template: { Center: [0, 0, 0], Radius: 100, Height: 100 },
      },
      'CylinderZones[].Center': { label: 'Centre', unit: 'm' },
      'CylinderZones[].Radius': { label: 'Radius', unit: 'm', min: 0 },
      'CylinderZones[].Height': { label: 'Height', unit: 'm', min: 0 },
      PolygonZones: { label: 'Polygons', help: 'Each zone a list of corner positions [x, height, z], edited as JSON.', when: ZONES },
      DisableVehicleDamageInSafeZone: { label: 'Indestructible vehicles', when: ZONES },
      DisablePlayerCollision: { label: 'Walk through players', when: ZONES },
      EnableForceSZCleanup: { label: 'Clear dropped items', help: 'Items players leave on the ground in a zone disappear after the time below.', when: ZONES },
      ItemLifetimeInSafeZone: {
        label: 'Item lifetime',
        unit: 's',
        min: 0,
        when: { path: 'EnableForceSZCleanup', equals: [true], reason: 'Only with clearing dropped items on' },
      },
      EnableForceSZCleanupVehicles: { label: 'Clear parked vehicles', help: 'A vehicle standing in a zone longer than the time below is deleted; leaving the zone resets the time.', when: ZONES },
      VehicleLifetimeInSafeZone: {
        label: 'Vehicle parking time',
        unit: 's',
        min: 0,
        when: { path: 'EnableForceSZCleanupVehicles', equals: [true], reason: 'Only with clearing parked vehicles on' },
      },
      ForceSZCleanup_ExcludedItems: { label: 'Never cleared', help: 'Class names of items and vehicles; subclasses count too.', when: ZONES },
      FrameRateCheckSafeZoneInMs: { label: 'Check interval', unit: 'ms', min: 0, help: 'How often the server checks who is inside a zone.', when: ZONES },
      ActorsPerTick: { label: 'Checks per interval', help: 'How many players, vehicles and items one check looks at.', when: ZONES },
    },
  },
];
