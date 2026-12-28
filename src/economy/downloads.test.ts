import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { ConfigFiles } from '../config/files.js';
import type { RecordEvent } from '../events.js';
import { LogBus } from '../logs.js';
import { UpdateWatcher } from '../maintenance/updates.js';
import { DEFAULT_CONTENT } from '../shared/defaults.js';
import { SteamCmd } from '../steam/steamcmd.js';
import { ECONOMY_CORE, testFolder, typesXml } from '../testing.js';
import { Economy } from './economy.js';

const { at, put, exists } = testFolder();
const mission = 'empty.test';
const core = `mpmissions/${mission}/cfgeconomycore.xml`;
const workshop = 'steamapps/workshop';
const modFile = (id: string, file: string) => `${workshop}/content/221100/${id}/${file}`;
const installed = (versions: Record<string, number>) =>
  put(`${workshop}/appworkshop_221100.acf`, `"AppWorkshop" { "WorkshopItemsInstalled" { ${Object.entries(versions).map(([id, time]) => `"${id}" { "timeupdated" "${time}" }`).join(' ')} } }`);
const downloaded = (id: string) => `Success. Downloaded item ${id} to "..."`;

function setup(exec: (args: string[]) => string | Promise<string>) {
  const content = {
    ...DEFAULT_CONTENT,
    mission,
    mods: [{ id: '7', name: 'guns', title: 'Guns', unusedEconomyFiles: ['ignored.xml'] }, { id: '8', name: 'cars', title: 'Cars' }],
  };
  const files = new ConfigFiles(at(), () => mission);
  const record = vi.fn<RecordEvent>();
  const steam: SteamCmd = new SteamCmd({
    dir: at('steamcmd'),
    homeDir: at('home'),
    serverDir: at(),
    credentials: () => ({ username: 'user', password: 'pass' }),
    keepMission: (task) => files.keepMission(task),
    watchModDownload: (id, firstInstall) => economy.watchDownload(id, firstInstall, record),
    exec: async (args) => exec(args),
  }, new LogBus());
  const economy = new Economy(files, () => content, (id) => steam.modDir(id), () => {});
  return { steam, economy, content, record };
}

describe('New economy files on Workshop download', () => {
  it('waits for the actual download, reports only new pending paths, and stays silent on rechecks and unchanged downloads', async () => {
    put(core, ECONOMY_CORE);
    put(modFile('7', 'old.xml'), typesXml('Old'));
    installed({ '7': 1000 });
    let latest = 1000;
    const { steam, economy, content, record } = setup(() => {
      put(modFile('7', 'old.xml'), typesXml('Changed'));
      put(modFile('7', 'new.xml'), typesXml('New'));
      put(modFile('7', 'ignored.xml'), typesXml('Ignored'));
      installed({ '7': latest });
      return downloaded('7');
    });
    const watcher = new UpdateWatcher({
      steam: { installedBuild: () => '1', latestBuild: async () => '1', installedMods: () => steam.installedMods() },
      workshop: { details: async () => new Map([['7', { title: 'Guns', timeUpdated: latest }]]) },
      mods: () => content.mods,
      downloadedAhead: () => true,
      busy: () => false,
      log: () => {},
    });
    await watcher.check();
    latest = 2000;
    await watcher.check();
    expect(watcher.state().mods[0]?.available).toBe(true);
    expect(economy.unloaded('7')).toEqual(['old.xml']);
    expect(record).not.toHaveBeenCalled();

    await steam.update({ game: false, modIds: ['7'] });
    expect(record.mock.calls).toEqual([['economy-files', 'Guns update ships 1 new economy file not loaded yet', { mods: ['7'], files: ['new.xml'] }]]);
    expect(economy.unloaded('7')).toEqual(['new.xml', 'old.xml']);
    await watcher.check();
    expect(watcher.state().mods[0]?.downloaded).toBe(true);
    await steam.update({ game: false, modIds: ['7'] });
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('reports a first install even without a prior mission or update check', async () => {
    const { steam, record } = setup(() => {
      put(core, ECONOMY_CORE);
      put(modFile('7', 'new.xml'), typesXml('New'));
      installed({ '7': 1000 });
      return ["Success! App '223350' fully installed.", downloaded('7')].join('\n');
    });
    expect(exists(core)).toBe(false);
    await steam.update({ game: true, modIds: ['7'] });
    expect(record.mock.calls).toEqual([['economy-files', 'Guns ships 1 new economy file not loaded yet', { mods: ['7'], files: ['new.xml'] }]]);
  });

  it('checks pending paths against the restored mission, not the temporary game download', async () => {
    const registered = ECONOMY_CORE.replace('</economycore>', '<ce folder="mods/guns"><file name="registered.xml" type="types" /></ce></economycore>');
    put(core, registered);
    const { steam, record } = setup(() => {
      expect(exists(core)).toBe(false); // The original mission has been set aside.
      put(core, ECONOMY_CORE);
      put(modFile('7', 'registered.xml'), typesXml('Already added'));
      put(modFile('7', 'new.xml'), typesXml('New'));
      installed({ '7': 1000 });
      return ["Success! App '223350' fully installed.", downloaded('7')].join('\n');
    });
    await steam.update({ game: true, modIds: ['7'] });
    expect(record.mock.calls).toEqual([['economy-files', 'Guns ships 1 new economy file not loaded yet', { mods: ['7'], files: ['new.xml'] }]]);
    expect(fs.readFileSync(at(core), 'utf8')).toBe(registered);
  });

  it('reports successful mods once and retains the original snapshot while retrying an incomplete mod', async () => {
    put(core, ECONOMY_CORE);
    put(modFile('7', 'old.xml'), typesXml('Old'));
    put(modFile('8', 'old.xml'), typesXml('Old'));
    installed({ '7': 1000, '8': 1000 });
    let attempts = 0;
    const { steam, record } = setup((args) => {
      if (++attempts === 1) {
        put(modFile('7', 'new.xml'), typesXml('New'));
        put(modFile('8', 'new.xml'), typesXml('New')); // A partial attempt wrote the XML.
        installed({ '7': 2000, '8': 1000 });
        return downloaded('7');
      }
      expect(args).not.toContain('workshop_download_item 221100 7');
      expect(args).toContain('workshop_download_item 221100 8');
      expect(record).toHaveBeenCalledTimes(1);
      installed({ '7': 2000, '8': 2000 });
      return downloaded('8');
    });
    await steam.update({ game: false, modIds: ['7', '8'] });
    expect(record.mock.calls).toEqual([
      ['economy-files', 'Guns update ships 1 new economy file not loaded yet', { mods: ['7'], files: ['new.xml'] }],
      ['economy-files', 'Cars update ships 1 new economy file not loaded yet', { mods: ['8'], files: ['new.xml'] }],
    ]);
  });

  it('does not announce an unsuccessful download or make an economy scan failure fail SteamCMD', async () => {
    put(core, ECONOMY_CORE);
    let success = false;
    const { steam, record } = setup(() => {
      put(modFile('7', 'new.xml'), typesXml('New'));
      if (!success) return 'ERROR! Download item 7 failed';
      installed({ '7': 1000 });
      fs.rmSync(at(core));
      return downloaded('7');
    });
    await expect(steam.update({ game: false, modIds: ['7'] })).rejects.toThrow('Mod download failed');
    expect(record).not.toHaveBeenCalled();
    success = true;
    await expect(steam.update({ game: false, modIds: ['7'] })).resolves.toBeUndefined();
    expect(record).not.toHaveBeenCalled();
  });
});
