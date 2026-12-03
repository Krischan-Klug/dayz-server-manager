import fs from 'node:fs';
import path from 'node:path';
import { Backups } from './backups.js';
import { checkContent } from './checks/content.js';
import { ConfigFiles } from './config/files.js';
import { ConfigStore } from './config/store.js';
import { CrashReports } from './crashes.js';
import { Economy } from './economy/economy.js';
import { loadEnv } from './env.js';
import { EventLog } from './events.js';
import { buildApp } from './http/app.js';
import { Auth } from './http/auth.js';
import { LogFiles } from './logfiles.js';
import { LogBus } from './logs.js';
import { Maintenance } from './maintenance/maintenance.js';
import { UpdateWatcher } from './maintenance/updates.js';
import { Hooks } from './hooks/hooks.js';
import { HookStore } from './hooks/store.js';
import { Metrics } from './metrics.js';
import { Packages } from './packages.js';
import { AccessLists } from './players/access.js';
import { AdminLog } from './players/adminlog.js';
import { Announcer } from './players/announcer.js';
import { Bans } from './players/bans.js';
import { KnownPlayers } from './players/known.js';
import { ScheduledMessages } from './players/messages.js';
import { PlayerTracker } from './players/tracker.js';
import { SecretStore } from './secrets.js';
import { ServerController } from './server/controller.js';
import { mirrorOf } from './server/mods.js';
import { RunnerClient } from './server/runner.js';
import type { Origin } from './shared/types.js';
import { SteamCmd } from './steam/steamcmd.js';
import { Workshop } from './steam/workshop.js';
import { UserStore } from './users.js';

const env = loadEnv();
const secrets = new SecretStore(env.secretsFile);
const users = new UserStore(env.usersFile, env.secrets.uiPassword);
const log = new LogBus();
log.redact(() => [...Object.values(env.secrets), ...secrets.redactable()]);
const logManager = (text: string) => log.push('manager', text);

const store = new ConfigStore(env.instanceFile, path.join(env.contentDir, 'content.yaml'), logManager);
const events = new EventLog(env.eventsFile, logManager);

const files = new ConfigFiles(env.serverDir, () => store.load().content.mission);
// Before anything else: a game update the manager did not see to its end left the mission folder set aside.
for (const mission of files.putBackMission()) logManager(`Mission folder ${mission} put back after an interrupted game update`);
const steam = new SteamCmd(
  {
    dir: env.steamcmdDir,
    homeDir: env.steamHomeDir,
    serverDir: env.serverDir,
    credentials: () => ({ username: secrets.values.steamUsername, password: secrets.values.steamPassword }),
    keepMission: (task) => files.keepMission(task),
  },
  log,
);

/** What archives record about where they come from. */
const origin = (): Origin => {
  const { instance, content } = store.load();
  return {
    instance: instance.name,
    mission: content.mission,
    gameBuild: steam.installedBuild(),
    mods: [...content.mods, ...content.serverMods].map(({ id, name, title }) => ({ id, name, title: title ?? name })),
  };
};
const { version } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
const packages = new Packages({
  contentDir: env.contentDir,
  serverDir: env.serverDir,
  files,
  dir: env.packagesDir,
  stagingDir: env.stagingDir,
  origin,
  managerVersion: version,
  record: events.record,
});
const backups = new Backups({
  dir: env.backupsDir,
  serverDir: env.serverDir,
  origin,
  keep: () => store.load().instance.backup.keep,
  record: events.record,
});
const crashes = new CrashReports({ dir: env.crashesDir, profilesDir: path.join(env.serverDir, 'profiles'), origin, log: logManager });
const workshop = new Workshop(() => secrets.values.steamApiKey);
const economy = new Economy(files, () => store.load().content, (id) => steam.modDir(id));
const tracker = new PlayerTracker();
const known = new KnownPlayers(env.playersFile, logManager);
tracker.on('joined', (player) => known.seen(player));
tracker.on('left', (player) => known.seen(player));
const runner = new RunnerClient({ url: env.runnerUrl, token: env.secrets.runnerToken });
const controller = new ServerController({
  serverDir: env.serverDir,
  ports: env.ports,
  rconHost: new URL(env.runnerUrl).hostname,
  rconPassword: env.secrets.rconPassword,
  adminPassword: () => secrets.values.adminPassword,
  runner,
  store,
  steam,
  backups,
  crashes,
  log,
  record: events.record,
  tracker,
  checkContent: () => checkContent(files, store.load().content),
});
const metrics = new Metrics({
  file: env.metricsFile,
  dataDir: env.dataDir,
  runner,
  players: () => (controller.state === 'stopped' ? null : controller.runStatus().players.length),
  record: events.record,
  log: logManager,
});
const watcher = new UpdateWatcher({
  steam,
  workshop,
  mods: () => {
    const { content } = store.load();
    return [...content.mods, ...content.serverMods];
  },
  downloadedAhead: (mod) => mirrorOf(mod, steam.modDir(mod.id), env.serverDir) === 'outdated',
  busy: () => controller.busy,
  log: logManager,
});
const announcer = new Announcer({
  command: (command) => controller.command(command),
  settings: () => store.load().instance,
  players: () => controller.runStatus().players.length,
  nextRestart: () => maintenance.nextRestart(),
});
const maintenance = new Maintenance({
  server: controller,
  announcer,
  watcher,
  steam,
  settings: () => store.load().instance,
  log: logManager,
  record: events.record,
});
const hooks = new Hooks({
  store: new HookStore(env.hooksFile),
  instance: () => store.load().instance.name,
  server: () => {
    const { name, maxPlayers } = store.load().instance;
    const { state, rconConnected, players } = controller.runStatus();
    return { name, state, players: rconConnected ? players.length : null, maxPlayers, restart: maintenance.status().restart, build: steam.installedBuild() };
  },
  log: logManager,
});
events.subscribe((event, data) => hooks.emit(event.type, event.text, data));
tracker.on('joined', ({ name, guid }) => hooks.emit('player-joined', `${name} joined`, { name, guid }));
tracker.on('left', ({ name, guid }) => hooks.emit('player-left', `${name} left`, { name, guid }));
const adminLog = new AdminLog({
  profilesDir: path.join(env.serverDir, 'profiles'),
  startedAt: () => controller.runStatus().startedAt,
  wanted: () => hooks.subscribes('player-killed'),
  onKill: ({ text, data }) => hooks.emit('player-killed', text, data),
  log: logManager,
});
const messages = new ScheduledMessages({
  settings: () => store.load().instance,
  server: () => {
    const { startedAt, rconConnected, players } = controller.runStatus();
    return { startedAt, playersOnline: rconConnected ? players.length : null };
  },
  nextRestart: () => maintenance.nextRestart(),
  announcer,
  tracker,
  log: logManager,
});
const app = buildApp({
  uiDir: env.uiDir,
  auth: new Auth({
    keyFile: env.sessionKeyFile,
    envPassword: env.secrets.uiPassword,
    users,
    setupOpen: () => !secrets.isSetUp && !users.hasBuiltIn,
    log: logManager,
  }),
  users,
  trustProxy: env.trustProxy,
  secureCookies: env.secureCookies,
  secrets,
  store,
  files,
  economy,
  packages,
  controller,
  maintenance,
  steam,
  workshop,
  events,
  hooks,
  backups,
  crashes,
  players: { announcer, known, bans: new Bans(env.serverDir, controller), access: new AccessLists(env.serverDir) },
  log,
  logFiles: new LogFiles(env.serverDir, () => controller.runStatus().startedAt),
  metrics,
  version,
  allowPrivateHooks: env.allowPrivateHooks,
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logManager(`${signal} received, shutting down`);
  maintenance.stop();
  messages.stop();
  metrics.stop();
  hooks.stop();
  adminLog.stop();
  // The game keeps running in the server container; the next manager takes it over.
  controller.detach();
  known.flush();
  await app.close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ host: '0.0.0.0', port: env.port });
logManager(`Manager ready on port ${env.port}, game port ${env.ports.game}`);
maintenance.start();
messages.start();
metrics.start();
hooks.start();
adminLog.start();

// Takes over a running server, or starts one per the settings, once the server container answers.
controller.attach();
