// Free of the schema library, so the UI can show the defaults too.
import type { ContentConfig, InstanceConfig } from './schema.js';

/** What a fresh instance starts with. */
export const DEFAULT_INSTANCE: InstanceConfig = {
  name: 'DayZ Server',
  maxPlayers: 60,
  password: '',
  autoStart: true,
  launchArgs: ['-adminlog', '-dologs', '-freezecheck'],
  keepLogs: 20,
  restart: { times: ['04:00', '10:00', '16:00', '22:00'], warnMinutes: [15, 5, 1], message: 'Server restart in {minutes} min: {reason}.' },
  updates: { checkMinutes: 10, game: true, mods: true, restartDelayMinutes: 5 },
  messages: { welcome: '', recurring: [] },
  backup: { onRestart: true, keep: 14 },
  notifications: { discordWebhook: '', events: ['crashed', 'start-failed', 'update-failed', 'updated', 'restarted', 'disk-low'] },
};

export const DEFAULT_CONTENT: ContentConfig = {
  mission: 'dayzOffline.chernarusplus',
  mods: [],
  serverMods: [],
  settings: {
    verifySignatures: 2,
    forceSameBuild: 1,
    guaranteedUpdates: 1,
    enableWhitelist: 0,
    disableVoN: 0,
    vonCodecQuality: 20,
    disable3rdPerson: 0,
    disableCrosshair: 0,
    disablePersonalLight: 1,
    lightingConfig: 0,
    serverTime: 'SystemTime',
    serverTimeAcceleration: 12,
    serverNightTimeAcceleration: 1,
    serverTimePersistent: 0,
    loginQueueConcurrentPlayers: 5,
    loginQueueMaxPlayers: 500,
    instanceId: 1,
    storageAutoFix: 1,
  },
};
