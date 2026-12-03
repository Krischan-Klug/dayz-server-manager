import fs from 'node:fs';
import path from 'node:path';
import { writeAtomic } from '../atomic.js';
import type { ServerConfig } from '../config/schema.js';
import { cfgLine, quote, type CfgValue, type ManagedKey } from '../shared/settings.js';
import { BATTLEYE } from './layout.js';

/** serverDZ.cfg content. Values the manager owns override same-named `settings` entries. */
export function renderServerCfg({ instance, content }: ServerConfig, queryPort: number, adminPassword: string): string {
  const managed: Record<ManagedKey, CfgValue> = {
    hostname: instance.name,
    password: instance.password,
    passwordAdmin: adminPassword,
    maxPlayers: instance.maxPlayers,
    steamQueryPort: queryPort,
  };
  return [
    ...Object.entries({ ...content.settings, ...managed }).map(([key, value]) => cfgLine(key, value)),
    `class Missions { class DayZ { template = ${quote(content.mission)}; }; };`,
    '',
  ].join('\n');
}

export function writeServerCfg(serverDir: string, config: ServerConfig, queryPort: number, adminPassword: string): void {
  writeAtomic(path.join(serverDir, 'serverDZ.cfg'), renderServerCfg(config, queryPort, adminPassword));
}

/**
 * BattlEye RCon config. BattlEye renames the file once it is active, so old ones are cleared.
 * RCon listens on all interfaces of the server container for the manager next to it; the port is
 * not published.
 */
export function writeBattlEyeCfg(serverDir: string, rconPort: number, rconPassword: string): void {
  const dir = path.join(serverDir, BATTLEYE);
  fs.mkdirSync(dir, { recursive: true });
  for (const entry of fs.readdirSync(dir)) {
    if (/^beserver.*\.cfg$/i.test(entry)) fs.rmSync(path.join(dir, entry));
  }
  // The file name must be lowercase on Linux.
  writeAtomic(path.join(dir, 'beserver_x64.cfg'), [`RConPassword ${rconPassword}`, 'RestrictRCon 0', `RConPort ${rconPort}`, 'RConIP 0.0.0.0', ''].join('\n'));
}

export function launchArgs(gamePort: number, mods: string[], serverMods: string[], extra: string[]): string[] {
  return [
    '-config=serverDZ.cfg',
    `-port=${gamePort}`,
    '-profiles=profiles',
    ...(mods.length > 0 ? [`-mod=${mods.join(';')}`] : []),
    ...(serverMods.length > 0 ? [`-servermod=${serverMods.join(';')}`] : []),
    ...extra,
  ];
}
