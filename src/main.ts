import path from 'node:path';
import { Backups } from './backups.js';
import { checkContent } from './checks/content.js';
import { ConfigFiles } from './config/files.js';
import { ConfigStore } from './config/store.js';
import { Economy } from './economy/economy.js';
import { loadEnv } from './env.js';
import { messageOf } from './errors.js';
import { EventLog } from './events.js';
import { buildApp } from './http/app.js';
import { Auth } from './http/auth.js';
import { LogBus } from './logs.js';
import { Maintenance } from './maintenance/maintenance.js';
import { UpdateWatcher } from './maintenance/updates.js';
import { DiscordNotifier } from './notify.js';
import { Packages } from './packages.js';
import { SecretStore } from './secrets.js';
import { ServerController } from './server/controller.js';
import { RunnerClient } from './server/runner.js';
import { SteamCmd } from './steam/steamcmd.js';
import { Workshop } from './steam/workshop.js';

const env = loadEnv();
const secrets = new SecretStore(env.secretsFile, env.secrets.uiPassword);
const log = new LogBus();
log.redact(() => [...Object.values(env.secrets), ...secrets.redactable()]);
const logManager = (text: string) => log.push('manager', text);

const store = new ConfigStore(env.instanceFile, path.join(env.contentDir, 'content.yaml'));
const events = new EventLog(env.eventsFile, logManager);
const notifier = new DiscordNotifier({ settings: () => store.load().instance, log: logManager });
events.subscribe((event) => void notifier.notify(event));

const files = new ConfigFiles(path.join(env.contentDir, 'files'), env.serverDir, env.manifestFile, () => store.load().content.mission);
const packages = new Packages(env.contentDir, files, env.packagesDir, env.stagingDir);
const backups = new Backups(env.backupsDir, env.serverDir);
const steam = new SteamCmd(
  {
    dir: env.steamcmdDir,
    homeDir: env.homeDir,
    serverDir: env.serverDir,
    credentials: () => ({ username: secrets.values.steamUsername, password: secrets.values.steamPassword }),
  },
  log,
);
const workshop = new Workshop(() => secrets.values.steamApiKey);
const economy = new Economy(files, () => store.load().content, (id) => steam.modDir(id));
const controller = new ServerController({
  serverDir: env.serverDir,
  ports: env.ports,
  rconHost: new URL(env.runnerUrl).hostname,
  rconPassword: env.secrets.rconPassword,
  adminPassword: () => secrets.values.adminPassword,
  host: new RunnerClient({ url: env.runnerUrl, token: env.secrets.runnerToken }),
  store,
  files,
  steam,
  backups,
  log,
  record: events.record,
  checkContent: () => checkContent(files, store.load().content),
});
const watcher = new UpdateWatcher({
  steam,
  workshop,
  mods: () => {
    const { content } = store.load();
    return [...content.mods, ...content.serverMods];
  },
  busy: () => controller.busy,
  log: logManager,
});
const maintenance = new Maintenance({
  server: controller,
  watcher,
  settings: () => store.load().instance,
  log: logManager,
  record: events.record,
});
const app = buildApp({
  uiDir: env.uiDir,
  auth: new Auth({
    keyFile: env.sessionKeyFile,
    envPassword: env.secrets.uiPassword,
    checkPassword: (candidate) => secrets.checkUiPassword(candidate),
  }),
  secrets,
  profilesDir: path.join(env.serverDir, 'profiles'),
  store,
  files,
  economy,
  packages,
  controller,
  maintenance,
  steam,
  workshop,
  events,
  notifier,
  backups,
  log,
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logManager(`${signal} received, shutting down`);
  maintenance.stop();
  // The game keeps running in the server container; the next manager takes it over.
  controller.detach();
  await app.close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ host: '0.0.0.0', port: env.port });
logManager(`Manager ready on port ${env.port}, game port ${env.ports.game}`);
maintenance.start();

// Takes over a running server, or starts one per the settings, once the server container answers.
controller.attach();
