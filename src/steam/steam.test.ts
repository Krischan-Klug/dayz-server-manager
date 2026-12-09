import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { HttpError } from '../errors.js';
import type { Fetch } from '../fetch.js';
import { LogBus } from '../logs.js';
import { settle, tempDir, tempFile } from '../testing.js';
import { lookup, parseKeyValues, readBlock } from './acf.js';
import type { SteamEvent } from './progress.js';
import { installSteamCmd, parseLatestBuild, scriptLine, steamAccountProblem, SteamCmd, SteamGuardRequired } from './steamcmd.js';
import { folderName, parseWorkshopId, Workshop } from './workshop.js';

const APP_INFO = `Redirecting stderr to '/home/steam/logs/stderr.txt'
Logging in user 'anonymous' to Steam Public...OK
AppID : 223350, change number : 31012345/0, last change : Mon Nov 30 10:00:00 2026
"223350"
{
\t"common"
\t{
\t\t"name"\t\t"DayZ Server"
\t}
\t"depots"
\t{
\t\t"branches"
\t\t{
\t\t\t"public"
\t\t\t{
\t\t\t\t"buildid"\t\t"26900000"
\t\t\t\t"timeupdated"\t\t"1764496800"
\t\t\t}
\t\t\t"experimental"
\t\t\t{
\t\t\t\t"buildid"\t\t"26950000"
\t\t\t}
\t\t}
\t}
}
Unloading Steam API...OK`;

describe('KeyValues', () => {
  it('parses nested blocks, escapes and comments', () => {
    const parsed = parseKeyValues(`// manifest
"AppState"
{
  "appid"   "223350"
  "name"    "Say \\"hi\\"\\tthere"
  "Empty" {}
  "InstalledDepots" { "223351" { "manifest" "42" } }
}`);
    expect(parsed).toEqual({ AppState: { appid: '223350', name: 'Say "hi"\tthere', Empty: {}, InstalledDepots: { '223351': { manifest: '42' } } } });
    expect(lookup(parsed, 'appstate', 'BUILDID')).toBeUndefined();
    expect(lookup(parsed, 'appstate', 'installeddepots', '223351', 'manifest')).toBe('42');
  });

  it('rejects broken documents', () => {
    expect(() => parseKeyValues('"a" { "b" "c"')).toThrow('missing }');
    expect(() => parseKeyValues('"a" "unterminated')).toThrow('unterminated');
    expect(() => parseKeyValues('"a" }')).toThrow('missing value');
  });

  it('finds a block inside other output', () => {
    expect(lookup(readBlock(APP_INFO, '223350') ?? undefined, 'common', 'name')).toBe('DayZ Server');
    expect(readBlock(APP_INFO, '221100')).toBeNull();
  });
});

describe('SteamCmd', () => {

  function steam(
    serverDir: string,
    answer: (args: string[], signal?: AbortSignal) => string | Promise<string>,
    credentials = { username: 'user', password: 'pass' },
  ) {
    const runs: string[][] = [];
    /** The runs made while the mission was kept */
    const kept: string[][] = [];
    let keeping = false;
    const log = new LogBus(1500, () => {});
    const cmd = new SteamCmd(
      {
        dir: serverDir,
        homeDir: serverDir,
        serverDir,
        credentials: () => credentials,
        keepMission: async (task) => {
          keeping = true;
          try {
            return await task();
          } finally {
            keeping = false;
          }
        },
        exec: async (args, signal) => {
          runs.push(args);
          if (keeping) kept.push(args);
          return answer(args, signal);
        },
      },
      log,
    );
    return { cmd, runs, kept, log, keeping: () => keeping };
  }

  const installGame = (serverDir: string, build: string) => {
    fs.mkdirSync(path.join(serverDir, 'steamapps/workshop'), { recursive: true });
    fs.writeFileSync(path.join(serverDir, 'steamapps/appmanifest_223350.acf'), `"AppState"\n{\n\t"appid"\t"223350"\n\t"buildid"\t"${build}"\n}\n`);
  };

  it('reads the latest build from app_info_print and the installed versions from the manifests', async () => {
    expect(parseLatestBuild(APP_INFO)).toBe('26900000');
    expect(() => parseLatestBuild('nothing')).toThrow('latest game build');

    const serverDir = tempDir();
    const { cmd, runs } = steam(serverDir, () => APP_INFO);
    expect(cmd.installedBuild()).toBeNull();
    expect(cmd.installedMods()).toEqual(new Map());

    installGame(serverDir, '26871320');
    fs.writeFileSync(
      path.join(serverDir, 'steamapps/workshop/appworkshop_221100.acf'),
      `"AppWorkshop" { "appid" "221100" "WorkshopItemsInstalled" { "3508468461" { "size" "1" "timeupdated" "1764000000" "manifest" "9" } } }`,
    );
    expect(cmd.installedBuild()).toBe('26871320');
    expect(cmd.installedMods()).toEqual(new Map([['3508468461', 1764000000]]));

    await expect(cmd.latestBuild()).resolves.toBe('26900000');
    expect(runs[0]).toEqual(['@NoPromptForPassword 1', 'login anonymous', 'app_info_update 1', 'app_info_print 223350', 'quit']);
  });

  it('sets the mission aside only once a queued game update really runs', async () => {
    const serverDir = tempDir();
    let release!: () => void;
    const first = new Promise<void>((resolve) => (release = resolve));
    const { cmd, runs, keeping } = steam(serverDir, async (script) => {
      if (script.includes('login anonymous')) await first;
      return "Success! App '223350' fully installed.";
    });
    const check = cmd.latestBuild().catch(() => {});
    const update = cmd.update({ game: true, modIds: [] });
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    // The update waits behind the check, with the mission still in place.
    expect(keeping()).toBe(false);
    release();
    await Promise.all([check, update]);
    expect(runs).toHaveLength(2);
  });

  it('updates the game only when asked, also when it is not installed, and retries mods', async () => {
    const serverDir = tempDir();
    let modRuns = 0;
    const { cmd, runs, kept } = steam(serverDir, (script) => {
      const lines = script.includes('app_update 223350') ? ["Success! App '223350' fully installed."] : [];
      if (script.includes('workshop_download_item 221100 7')) lines.push('Downloading item 7 ...');
      if (script.includes('workshop_download_item 221100 7') && ++modRuns > 1) lines.push('Success. Downloaded item 7 to "..."');
      return lines.join('\n');
    });

    // Not installed and not asked for: nothing runs. Whether the game is to be installed is the controller's to say.
    await cmd.update({ game: false, modIds: [] });
    expect(runs).toEqual([]);

    // Asked for, with the mission kept.
    await cmd.update({ game: true, modIds: [] });
    expect(runs).toEqual([['@NoPromptForPassword 1', expect.stringMatching(/^force_install_dir /), 'login user pass', 'app_update 223350', 'quit']]);
    expect(kept).toEqual(runs);
    runs.length = 0;

    const steps: SteamEvent[] = [];
    await cmd.update({ game: false, modIds: ['7'] }, { progress: (step) => steps.push(step) });
    expect(runs).toHaveLength(2);
    expect(runs.some((script) => script.includes('app_update 223350'))).toBe(false);
    expect(kept).toHaveLength(1);
    // Every step SteamCMD reports, and the second attempt in between.
    expect(steps).toEqual([
      { kind: 'mod', id: '7' },
      { kind: 'attempt', attempt: 2, attempts: 3 },
      { kind: 'mod', id: '7' },
      { kind: 'mod-done', id: '7' },
    ]);
  });

  it('runs one SteamCMD process at a time', async () => {
    let active = 0;
    let most = 0;
    const { cmd } = steam(tempDir(), async () => {
      most = Math.max(most, ++active);
      // Gives any other call the chance to start meanwhile.
      await settle();
      active--;
      return APP_INFO;
    });
    await Promise.all([cmd.latestBuild(), cmd.latestBuild(), cmd.latestBuild()]);
    expect(most).toBe(1);
  });

  it('ends an aborted update without another attempt, never starts one aborted while it waits, and runs the next after it', async () => {
    const serverDir = tempDir();
    installGame(serverDir, '1');
    /** A download that goes on until it is aborted, like the SteamCMD process. */
    const { cmd, runs } = steam(serverDir, (script, signal) =>
      script.includes('login anonymous') ? APP_INFO : new Promise((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason))),
    );
    const stop = new AbortController();
    const running = cmd.update({ game: false, modIds: ['7'] }, { signal: stop.signal });
    const waiting = cmd.update({ game: false, modIds: ['8'] }, { signal: stop.signal });
    const next = cmd.latestBuild();
    await vi.waitFor(() => expect(runs).toHaveLength(1));

    stop.abort(new Error('taken over'));
    await expect(running).rejects.toThrow('taken over');
    await expect(waiting).rejects.toThrow('taken over');
    await expect(next).resolves.toBe('26900000');
    expect(runs.map((script) => script.at(-2))).toEqual(['workshop_download_item 221100 7', 'app_info_print 223350']);
  });

  it('checks a login without downloading and reports what Steam says', async () => {
    let output = "Loading Steam API...OK\nLogging in user 'someone' [U:1:1] to Steam Public...OK\nWaiting for user info...OK";
    const { cmd, runs, log } = steam(tempDir(), () => output);
    const steps: SteamEvent[] = [];
    await cmd.checkLogin({ username: 'someone', password: 'candidate' }, (step) => steps.push(step));
    expect(runs[0]).toEqual(['@NoPromptForPassword 1', 'login someone candidate', 'quit']);
    // The caller hears the step, and the log nothing: nothing would mask an account that is not saved.
    expect(steps).toEqual([{ kind: 'login' }]);
    expect(log.retained()).toEqual([]);

    output = "Logging in user 'someone' to Steam Public...FAILED (Invalid Password)";
    await expect(cmd.checkLogin({ username: 'someone', password: 'x' })).rejects.toThrow('wrong account name or password');
    output = "Logging in user 'someone' to Steam Public...FAILED (Account Logon Denied)";
    await expect(cmd.checkLogin({ username: 'someone', password: 'x' })).rejects.toThrow(SteamGuardRequired);
    output = "Logging in user 'someone' to Steam Public...FAILED (Rate Limit Exceeded)";
    await expect(cmd.checkLogin({ username: 'someone', password: 'x' })).rejects.toThrow('too many attempts');
    output = "Logging in user 'someone' to Steam Public...FAILED (Something New)";
    await expect(cmd.checkLogin({ username: 'someone', password: 'x' })).rejects.toThrow('Steam login failed: Something New');
  });

  it('sends a Steam Guard code on the login line, and asks for one when Steam wants it', async () => {
    // SteamCMD says it was given a code: that is no failure.
    let output = "Steam Guard code provided.\nLogging in user 'someone' [U:1:1] to Steam Public...OK\nWaiting for user info...OK";
    const { cmd, runs } = steam(tempDir(), () => output);
    await cmd.checkLogin({ username: 'someone', password: 'candidate', guardCode: 'AB12C' });
    expect(runs[0]).toEqual(['@NoPromptForPassword 1', 'login someone candidate AB12C', 'quit']);

    // Without a code, as Steam answers an unknown computer.
    output = 'This computer has not been authenticated for your account using Steam Guard.\nERROR (Account Logon Denied)';
    await expect(cmd.checkLogin({ username: 'someone', password: 'candidate' })).rejects.toThrow(/Steam Guard is on for this account/);
    // A code Steam does not take: asked for again, with its own message.
    output = "Steam Guard code provided.\nLogging in user 'someone' to Steam Public...FAILED (Invalid Login Auth Code)";
    const refused = cmd.checkLogin({ username: 'someone', password: 'candidate', guardCode: 'WRONG' });
    await expect(refused).rejects.toThrow(SteamGuardRequired);
    await expect(refused).rejects.toThrow(/did not accept the Steam Guard code/);

    expect(steamAccountProblem({ username: 'someone', password: 'x', guardCode: 'a b' })).toMatch(/Steam Guard code/);
    expect(steamAccountProblem({ username: 'someone', password: 'x', guardCode: 'AB12C' })).toBeNull();
  });

  it('tells a download that Steam Guard stopped where to enter a new code', async () => {
    const { cmd } = steam(tempDir(), () => "Logging in user 'user' to Steam Public...FAILED (Account Logon Denied)");
    const failed = cmd.update({ game: true, modIds: [] });
    await expect(failed).rejects.toThrow(/Steam Guard needs a new code/);
    await expect(failed).rejects.not.toThrow(SteamGuardRequired);
  });

  it('uses the account as it is at each download', async () => {
    const credentials = { username: '', password: '' };
    const { cmd, runs } = steam(tempDir(), () => "Success! App '223350' fully installed.", credentials);
    expect(cmd.configured).toBe(false);
    await expect(cmd.update({ game: true, modIds: [] })).rejects.toThrow('No Steam account is set');

    Object.assign(credentials, { username: 'changed', password: 'secret' });
    expect(cmd.configured).toBe(true);
    await cmd.update({ game: true, modIds: [] });
    expect(runs[0]).toContain('login changed secret');
  });

  it('passes every value as one argument of its own command, and refuses what cannot be', async () => {
    const { cmd, runs } = steam(tempDir(), () => "Logging in user 'someone' to Steam Public...OK");
    await cmd.checkLogin({ username: 'someone', password: 'pa ss +quit;app_update 1' });
    expect(runs[0]![1]).toBe('login someone "pa ss +quit;app_update 1"');
    expect(scriptLine(['force_install_dir', '/data/server'])).toBe('force_install_dir /data/server');

    for (const account of [
      { username: 'someone +quit', password: 'x' },
      { username: 'so', password: 'x' },
      { username: 'someone', password: 'x" +app_update 1' },
      { username: 'someone', password: 'x\nquit' },
    ]) {
      await expect(cmd.checkLogin(account)).rejects.toThrow(/Steam account name|cannot be passed to SteamCMD/);
    }
    expect(runs).toHaveLength(1);
    expect(steamAccountProblem({ username: 'some_one1', password: 'any thing+;' })).toBeNull();
  });
});

describe('installSteamCmd', () => {
  /** A .tar.gz of the given files, as a file:// URL. */
  function tarball(files: string[]): string {
    const source = tempDir();
    for (const file of files) {
      fs.mkdirSync(path.dirname(path.join(source, file)), { recursive: true });
      fs.writeFileSync(path.join(source, file), '#!/bin/sh\n');
    }
    execFileSync('tar', ['-czf', 'steamcmd.tar.gz', ...files], { cwd: source });
    return pathToFileURL(path.join(source, 'steamcmd.tar.gz')).href;
  }

  it('fails on a failed download or an incomplete archive, leaves nothing behind and starts clean next time', async () => {
    const dir = tempFile('steamcmd');
    // A previous attempt left a partial installation behind.
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'steamcmd.sh'), '');

    await expect(installSteamCmd(dir, pathToFileURL(path.join(dir, 'missing.tar.gz')).href)).rejects.toThrow('SteamCMD could not be installed');
    expect(fs.existsSync(dir)).toBe(false);
    await expect(installSteamCmd(dir, tarball(['steamcmd.sh']))).rejects.toThrow('the download is incomplete');
    expect(fs.existsSync(dir)).toBe(false);

    await installSteamCmd(dir, tarball(['steamcmd.sh', 'linux32/steamcmd']));
    expect(fs.readdirSync(dir).sort()).toEqual(['linux32', 'steamcmd.sh']);
    expect(fs.readdirSync(path.dirname(dir))).toEqual(['steamcmd']);
  });
});

/** A fake Steam Web API: answers by endpoint and records the requests. */
function steamApi(answers: Record<string, (params: URLSearchParams) => object>) {
  const requests: { url: string; params: URLSearchParams }[] = [];
  const fetchFn: Fetch = async (url, init) => {
    const [base, query] = url.split('?');
    const params = new URLSearchParams(init.body ? String(init.body) : query);
    requests.push({ url: base!, params });
    const endpoint = Object.keys(answers).find((name) => base!.includes(name));
    return endpoint ? Response.json({ response: answers[endpoint]!(params) }) : new Response('', { status: 404 });
  };
  return { fetchFn, requests };
}

const file = (id: string, title: string, app = 221100) => ({ publishedfileid: id, result: 1, title, consumer_app_id: app, time_updated: 1764000000 });
const DETAILS = {
  '1': file('1', 'Community Framework'),
  '2': file('2', 'Sahrani'),
  '3': file('3', 'Arma thing', 107410),
};
const details = (params: URLSearchParams) => ({
  publishedfiledetails: [...params.entries()]
    .filter(([key]) => key.startsWith('publishedfileids'))
    .map(([, id]) => DETAILS[id as keyof typeof DETAILS] ?? { publishedfileid: id, result: 9 }),
});
const notACollection = (params: URLSearchParams) => ({ collectiondetails: [{ publishedfileid: params.get('publishedfileids[0]'), result: 9 }] });

const noKey = () => '';

const rejection = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: HttpError) => ({ status: error.status, message: error.message }),
  );

describe('Workshop', () => {
  it('reads the id from a Workshop link or a bare id', () => {
    expect(parseWorkshopId(' 3508468461 ')).toBe('3508468461');
    expect(parseWorkshopId('https://steamcommunity.com/sharedfiles/filedetails/?id=1559212036&searchtext=cf')).toBe('1559212036');
    expect(parseWorkshopId('https://steamcommunity.com/workshop/filedetails/?l=german&id=42')).toBe('42');
    expect(parseWorkshopId('https://steamcommunity.com/sharedfiles/filedetails/')).toBeNull();
    expect(parseWorkshopId('community framework')).toBeNull();
  });

  it('derives a folder name from the title', () => {
    expect(folderName('Community Framework', '1')).toBe('community-framework');
    expect(folderName('  [CF] Dabs Framework v2.0!  ', '1')).toBe('cf-dabs-framework-v2-0');
    expect(folderName('Карта', '3508468461')).toBe('3508468461');
  });

  it('reports title and update time of many items in one request', async () => {
    const { fetchFn, requests } = steamApi({ GetPublishedFileDetails: details });
    const found = await new Workshop(noKey,fetchFn).details(['1', '2', '9']);
    expect([...found.keys()]).toEqual(['1', '2']);
    expect(found.get('2')).toEqual({ id: '2', title: 'Sahrani', appId: 221100, timeUpdated: 1764000000 });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.params.get('itemcount')).toBe('3');
    expect(await new Workshop(noKey,fetchFn).details([])).toEqual(new Map());
  });

  it('resolves a mod, with its required items only when a key is set', async () => {
    const api = steamApi({
      GetCollectionDetails: notACollection,
      GetPublishedFileDetails: details,
      'IPublishedFileService/GetDetails': () => ({ publishedfiledetails: [{ result: 1, children: [{ publishedfileid: '1', sortorder: 1, file_type: 0 }] }] }),
    });
    const link = 'https://steamcommunity.com/sharedfiles/filedetails/?id=2';
    expect(await new Workshop(noKey,api.fetchFn).resolve(link)).toEqual([{ id: '2', title: 'Sahrani', name: 'sahrani', requires: [] }]);
    expect(await new Workshop(() => 'key',api.fetchFn).resolve(link)).toEqual([
      { id: '2', title: 'Sahrani', name: 'sahrani', requires: [{ id: '1', title: 'Community Framework' }] },
    ]);
    expect(api.requests.find((request) => request.url.includes('GetDetails'))?.params.get('includechildren')).toBe('true');
  });

  it('resolves the DayZ mods of a collection in collection order', async () => {
    const { fetchFn } = steamApi({
      GetCollectionDetails: () => ({
        collectiondetails: [{ publishedfileid: '50', result: 1, children: ['2', '3', '1'].map((id, sortorder) => ({ publishedfileid: id, sortorder, filetype: 0 })) }],
      }),
      GetPublishedFileDetails: details,
    });
    expect((await new Workshop(noKey,fetchFn).resolve('50')).map((item) => item.title)).toEqual(['Sahrani', 'Community Framework']);

    const empty = steamApi({ GetCollectionDetails: () => ({ collectiondetails: [{ result: 1, children: [{ publishedfileid: '3' }] }] }), GetPublishedFileDetails: details });
    expect(await rejection(new Workshop(noKey,empty.fetchFn).resolve('51'))).toEqual({ status: 422, message: 'Workshop collection 51 contains no DayZ mods' });
  });

  it('refuses items of other games, unknown items and input without an id', async () => {
    const { fetchFn } = steamApi({ GetCollectionDetails: notACollection, GetPublishedFileDetails: details });
    const workshop = new Workshop(noKey,fetchFn);
    expect(await rejection(workshop.resolve('3'))).toEqual({ status: 422, message: 'Workshop item 3 is not a DayZ mod' });
    expect(await rejection(workshop.resolve('9'))).toEqual({ status: 404, message: 'Workshop item 9 was not found' });
    expect(await rejection(workshop.resolve('no id here'))).toMatchObject({ status: 400 });
    expect(await rejection(new Workshop(noKey,async () => Promise.reject(new Error('offline'))).details(['1']))).toMatchObject({ status: 502 });
  });

  it('searches with a key and reports "not configured" without one', async () => {
    const { fetchFn, requests } = steamApi({
      QueryFiles: () => ({
        total: 41,
        publishedfiledetails: [{ ...file('2', 'Sahrani'), preview_url: 'https://img/2.jpg', file_size: '2554807928', subscriptions: 5000 }],
      }),
    });
    expect(await new Workshop(noKey,fetchFn).search('sahrani', 1)).toEqual({ configured: false, total: 0, items: [] });
    expect(requests).toHaveLength(0);

    expect(await new Workshop(() => 'key',fetchFn).search('sahrani', 3)).toEqual({
      configured: true,
      total: 41,
      items: [
        { id: '2', title: 'Sahrani', previewUrl: 'https://img/2.jpg', fileSize: 2554807928, updatedAt: '2025-11-24T16:00:00.000Z', subscriptions: 5000 },
      ],
    });
    expect(Object.fromEntries(requests[0]!.params)).toMatchObject({
      key: 'key',
      appid: '221100',
      search_text: 'sahrani',
      page: '3',
      numperpage: '20',
      query_type: '12',
      return_details: 'true',
    });

    // Without text: the most subscribed, not a text search with nothing to match.
    await new Workshop(() => 'key', fetchFn).search('', 1);
    expect(Object.fromEntries(requests[1]!.params)).toMatchObject({ search_text: '', page: '1', query_type: '9' });
  });

  it('uses the key as it is at each request', async () => {
    const { fetchFn, requests } = steamApi({ QueryFiles: () => ({ total: 0, publishedfiledetails: [] }) });
    let key = '';
    const workshop = new Workshop(() => key, fetchFn);
    expect((await workshop.search('', 1)).configured).toBe(false);
    key = 'later';
    expect((await workshop.search('', 1)).configured).toBe(true);
    expect(requests[0]!.params.get('key')).toBe('later');
  });

  it('checks a key with one search and reports a rejected one', async () => {
    const accepted = steamApi({ QueryFiles: () => ({ total: 1, publishedfiledetails: [] }) });
    await new Workshop(noKey, accepted.fetchFn).checkKey('candidate');
    expect(accepted.requests).toHaveLength(1);
    expect(accepted.requests[0]!.params.get('key')).toBe('candidate');

    const rejected = new Workshop(noKey, async () => new Response('Forbidden', { status: 403 }));
    expect(await rejection(rejected.checkKey('candidate'))).toMatchObject({ status: 422, message: expect.stringContaining('rejected the Steam Web API key') });
  });
});
