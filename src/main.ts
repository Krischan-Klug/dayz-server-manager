import fs from 'node:fs';
import path from 'node:path';
import { AccountStore } from './accounts.js';
import { checkContent } from './checks/content.js';
import { ConfigFiles } from './config/files.js';
import { ConfigStore } from './config/store.js';
import { CrashReports } from './crashes.js';
import { Backups } from './data/backups.js';
import { Packages } from './data/packages.js';
import { Economy } from './economy/economy.js';
import { loadEnv } from './env.js';
import { EventLog } from './events.js';
import { Hooks } from './hooks/hooks.js';
import { HookStore } from './hooks/store.js';
import { buildApp } from './http/app.js';
import { Auth } from './http/auth.js';
import { LogFiles } from './logfiles.js';
import { LogBus } from './logs.js';
import { Maintenance } from './maintenance/maintenance.js';
import { UpdateWatcher } from './maintenance/updates.js';
import { Metrics } from './metrics.js';
import { AccessLists } from './players/access.js';
import { AdminLog } from './players/adminlog.js';
import { Announcer } from './players/announcer.js';
import { Bans } from './players/bans.js';
import { KnownPlayers } from './players/known.js';
import { ScheduledMessages } from './players/messages.js';
import { PlayerTracker } from './players/tracker.js';
import { ServerController } from './server/controller.js';
import { mirrorOf } from './server/mods.js';
import { RunnerClient } from './server/runner.js';
import { modInfo } from './shared/mods.js';
import type { Origin } from './shared/types.js';
import { SteamCmd } from './steam/steamcmd.js';
import { Workshop } from './steam/workshop.js';
import { UserStore } from './users.js';

const env = loadEnv();
const accounts = new AccountStore(env.accountsFile);
const users = new UserStore(env.usersFile, env.secrets.uiPassword);
const log = new LogBus();
log.redact(() => [...Object.values(env.secrets), ...accounts.redactable()]);
const logManager = (text: string) => log.push('manager', text);

const store = new ConfigStore(env.instanceFile, path.join(env.contentDir, 'content.yaml'), logManager);
const events = new EventLog(env.eventsFile, logManager);

/** The settings of this installation and what the server is, as they are now. */
const instance = () => store.load().instance;
const content = () => store.load().content;

const files = new ConfigFiles(env.serverDir, () => content().mission);
// Before anything else: a game update the manager did not see to its end left the mission folder set aside.
for (const mission of files.putBackMission()) logManager(`Mission folder ${mission} put back after an interrupted game update`);
const steam: SteamCmd = new SteamCmd(
  {
    dir: env.steamcmdDir,
    homeDir: env.steamHomeDir,
    serverDir: env.serverDir,
    credentials: () => ({ username: accounts.values.steamUsername, password: accounts.values.steamPassword }),
    keepMission: (task) => files.keepMission(task),
    watchModDownload: (id, firstInstall) => economy.watchDownload(id, firstInstall, events.record),
  },
  log,
);

/** What archives record about where they come from. */
const origin = (): Origin => {
  const { mission, mods, serverMods } = content();
  return { instance: instance().name, mission, gameBuild: steam.installedBuild(), mods: [...mods, ...serverMods].map(modInfo) };
};
const { version } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
const packages = new Packages({
  store,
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
  keep: () => instance().backup.keep,
  record: events.record,
  log: logManager,
});
const crashes = new CrashReports({ dir: env.crashesDir, serverDir: env.serverDir, origin, log: logManager });
const workshop = new Workshop(() => accounts.values.steamApiKey);
const economy = new Economy(files, content, (id) => steam.modDir(id), (next) => void store.saveContent(next));
const tracker = new PlayerTracker();
const known = new KnownPlayers(env.playersFile, logManager);
tracker.on('joined', (player) => known.joined(player));
tracker.on('left', (player) => known.left(player));
tracker.onAdopted((players) => known.adopt(players));
const runner = new RunnerClient({ url: env.runnerUrl, token: env.secrets.runnerToken });
const controller = new ServerController({
  serverDir: env.serverDir,
  ports: env.ports,
  rconHost: new URL(env.runnerUrl).hostname,
  rconPassword: env.secrets.rconPassword,
  adminPassword: () => accounts.values.adminPassword,
  runner,
  store,
  steam,
  crashes,
  log,
  record: events.record,
  tracker,
  checkContent: () => checkContent(files, content()),
});
const metrics = new Metrics({
  file: env.metricsFile,
  dataDir: env.dataDir,
  runner,
  players: () => controller.runStatus().playersOnline,
  record: events.record,
  log: logManager,
});
const watcher = new UpdateWatcher({
  steam,
  workshop,
  mods: () => {
    const { mods, serverMods } = content();
    return [...mods, ...serverMods];
  },
  downloadedAhead: (mod) => mirrorOf(mod, steam.modDir(mod.id), env.serverDir) === 'outdated',
  busy: () => controller.busy,
  log: logManager,
});
const announcer = new Announcer({
  command: (command) => controller.command(command),
  settings: instance,
  playersOnline: () => controller.runStatus().playersOnline,
  nextRestart: () => maintenance.nextRestart(),
});
const maintenance = new Maintenance({
  server: controller,
  backup: () => backups.duringRestart(controller),
  announcer,
  watcher,
  steam,
  settings: instance,
  log: logManager,
});
const hooks = new Hooks({
  store: new HookStore(env.hooksFile),
  instance: () => instance().name,
  server: () => {
    const { name, maxPlayers } = instance();
    const { state, playersOnline } = controller.runStatus();
    return { name, state, players: playersOnline, maxPlayers, restart: maintenance.status().restart, build: steam.installedBuild() };
  },
  log: logManager,
});
events.subscribe((event, data) => hooks.emit(event.type, event.text, data));
tracker.on('joined', ({ name, guid }) => hooks.emit('player-joined', `${name} joined`, { name, guid }));
tracker.on('left', ({ name, guid }) => hooks.emit('player-left', `${name} left`, { name, guid }));
const adminLog = new AdminLog({
  serverDir: env.serverDir,
  startedAt: () => controller.runStatus().startedAt,
  wanted: () => hooks.subscribes('player-killed'),
  onKill: ({ text, data }) => hooks.emit('player-killed', text, data),
  log: logManager,
});
const messages = new ScheduledMessages({
  settings: instance,
  server: () => controller.runStatus(),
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
    setupOpen: () => !accounts.isSetUp && !users.hasBuiltIn,
    log: logManager,
  }),
  users,
  trustProxy: env.trustProxy,
  secureCookies: env.secureCookies,
  accounts,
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

/** What stops each loop of the manager again. */
const stoppers: (() => void)[] = [];
let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logManager(`${signal} received, shutting down`);
  for (const stop of stoppers) stop();
  // The game keeps running in the server container; the next manager takes it over.
  controller.detach();
  // Sessions going stay open in the file: the game runs on and the next manager takes them over.
  known.flush(true);
  await app.close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ host: '0.0.0.0', port: env.port });
logManager(`Manager ready on port ${env.port}, game port ${env.ports.game}`);
stoppers.push(maintenance.start(), messages.start(), metrics.start(), hooks.start(), adminLog.start());

// Takes over a running server, or starts one per the settings, once the server container answers.
controller.attach();
