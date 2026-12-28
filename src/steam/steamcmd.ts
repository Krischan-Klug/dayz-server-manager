import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LogBus } from '../logs.js';
import { runProcess } from '../process.js';
import { messageOf } from '../shared/format.js';
import { lookup, parseKeyValues, readBlock } from './acf.js';
import { parseSteamLine, type SteamEvent } from './progress.js';

/** Steam's app id of the DayZ server */
const SERVER_APP = '223350';
/** Steam's app id of DayZ, the game: Workshop items belong to it */
export const GAME_APP = '221100';
const TARBALL = 'https://steamcdn-a.akamaihd.net/client/installer/steamcmd_linux.tar.gz';
const MOD_ATTEMPTS = 3;

/**
 * How long each kind of run may stay silent before it is ended. A login waits silently at a
 * Steam Guard prompt; a Workshop download prints nothing until the item is complete.
 */
const IDLE_MS = {
  login: 3 * 60_000,
  info: 5 * 60_000,
  download: 60 * 60_000,
  install: 5 * 60_000,
};

/** What Steam allows in an account name. */
const STEAM_ACCOUNT_NAME = /^[A-Za-z0-9_]{3,64}$/;
/** A Steam Guard code, from the e-mail Steam sends or from the authenticator app */
const STEAM_GUARD_CODE = /^[A-Za-z0-9]{4,12}$/;
/** Characters a value in a SteamCMD script cannot contain: it could end its argument or its line. */
const UNSCRIPTABLE = /["\x00-\x1f\x7f]/;
/** Values written without quotes */
const PLAIN = /^[\w./:-]+$/;

/** What a run says when Steam Guard stops it and no one is there to give a code: a download, not a check. */
const GUARD_STOPPED = 'Steam login failed: Steam Guard needs a new code for this account. Enter the account again under Config → Access & permissions.';

const FAILURES: [RegExp, string][] = [
  [/Invalid Password/i, 'Steam login failed: wrong account name or password'],
  [/Steam Guard|Two-factor|Account Logon Denied|Auth Code/i, GUARD_STOPPED],
  [/Rate Limit Exceeded/i, 'Steam login failed: too many attempts, try again later'],
  [/No subscription/i, 'The Steam account does not own the required app'],
];

/**
 * The login of an account with Steam Guard on, which Steam lets through only with a code. The
 * message says what to enter; the UI shows a field for the code when it sees this error.
 */
export class SteamGuardRequired extends Error {}

interface SteamCredentials {
  username: string;
  password: string;
  /** A Steam Guard code, for the one login that authorizes this installation; later logins need none */
  guardCode?: string;
}

interface SteamOptions {
  dir: string;
  homeDir: string;
  serverDir: string;
  /** The Steam account, asked for at every use */
  credentials: () => SteamCredentials;
  /** Runs a game install or update so that it cannot replace the current mission folder */
  keepMission: <T>(task: () => Promise<T>) => Promise<T>;
  /** Captures a mod before downloading; the returned callback runs only after its successful download. */
  watchModDownload?: (id: string, firstInstall: boolean) => () => void;
  /** Replaces the SteamCMD process, for tests: gets the script lines and the run's abort signal, resolves with the output. */
  exec?: (script: string[], signal?: AbortSignal) => Promise<string>;
}

/**
 * The problem SteamCMD reports in its output, null when there is none. SteamCMD says "Steam Guard
 * code provided." when it was given one, which is no problem.
 */
const failureOf = (output: string) => {
  const reported = output.replace(/^.*Steam Guard code provided.*$/gim, '');
  return FAILURES.find(([pattern]) => pattern.test(reported))?.[1] ?? null;
};

/** Why SteamCMD cannot use this account, null when it can. */
export function steamAccountProblem({ username, password, guardCode }: SteamCredentials): string | null {
  if (!STEAM_ACCOUNT_NAME.test(username)) return 'A Steam account name has 3 to 64 letters, digits or _';
  if (!password || UNSCRIPTABLE.test(password)) return 'Steam passwords with " or control characters cannot be passed to SteamCMD';
  if (guardCode && !STEAM_GUARD_CODE.test(guardCode)) return 'A Steam Guard code is letters and digits only, usually 5';
  return null;
}

/**
 * One line of a SteamCMD script. Every value stays exactly one argument of this one command: it is
 * quoted unless it is plain, and a value that could end the quotes or the line is refused.
 */
export function scriptLine([command, ...args]: string[]): string {
  const quoted = args.map((value) => {
    if (UNSCRIPTABLE.test(value)) throw new Error('A value contains " or a control character and cannot be passed to SteamCMD');
    return PLAIN.test(value) ? value : `"${value}"`;
  });
  return [command, ...quoted].join(' ');
}

export interface UpdateRequest {
  /** Install or update the game server */
  game: boolean;
  modIds: string[];
}

export interface UpdateOptions {
  /** Hears where the run is: each step SteamCMD reports, and each further attempt */
  progress?: (event: SteamEvent) => void;
  /**
   * Ends the update when aborted: the SteamCMD run in progress is ended, none follows, and the
   * update rejects with the signal's reason. SteamCMD resumes a partial download on its next run.
   */
  signal?: AbortSignal;
}

/** The latest public build of the server in `app_info_print` output. */
export function parseLatestBuild(output: string): string {
  const app = readBlock(output, SERVER_APP) ?? undefined;
  const build = lookup(app, 'depots', 'branches', 'public', 'buildid') ?? lookup(app, 'branches', 'public', 'buildid');
  if (typeof build !== 'string' || !/^\d+$/.test(build)) throw new Error('Steam did not report the latest game build');
  return build;
}

interface RunOptions extends UpdateOptions {
  idleMs: number;
  idleMessage?: string;
  logged?: boolean;
  keepMission?: boolean;
  /** Runs inside the SteamCMD queue, outside of the mission being set aside. */
  before?: () => void;
  after?: (output: string) => void;
}

/** Both parts of SteamCMD are there: the script and the binary it runs. */
const isComplete = (dir: string) => ['steamcmd.sh', 'linux32/steamcmd'].every((file) => fs.existsSync(path.join(dir, file)));

/**
 * Downloads and unpacks SteamCMD into `dir`, unless it is complete there. It is unpacked next to
 * `dir` and moved there only once complete, so a failed attempt leaves nothing behind and the
 * next one starts clean.
 */
export async function installSteamCmd(dir: string, url: string, onLine?: (line: string) => void): Promise<void> {
  if (isComplete(dir)) return;
  const staging = `${dir}.partial`;
  const archive = `${dir}.tar.gz`;
  const step = { idleMs: IDLE_MS.install, idleMessage: 'the download stalled', check: true, onLine };
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  try {
    await runProcess('curl', ['-fsSL', '-o', archive, url], step);
    // Relative to the working folder: GNU tar takes a drive letter for a remote host.
    await runProcess('tar', ['-xzf', path.relative(staging, archive)], { ...step, cwd: staging });
    if (!isComplete(staging)) throw new Error('the download is incomplete');
    fs.renameSync(staging, dir);
  } catch (error) {
    throw new Error(`SteamCMD could not be installed: ${messageOf(error)}`);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
    fs.rmSync(archive, { force: true });
  }
}

/**
 * Installs and updates the DayZ server and Workshop mods through SteamCMD, one SteamCMD process at
 * a time. Each run gets its commands as a script file, never as command line arguments: SteamCMD
 * splits its arguments at every `+`, so a password such as `x +quit` would turn into commands.
 */
export class SteamCmd {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly options: SteamOptions,
    private readonly log: LogBus,
  ) {}

  get configured(): boolean {
    const { username, password } = this.options.credentials();
    return Boolean(username && password);
  }

  /** Whether SteamCMD itself is installed; it installs itself on first use. */
  get installed(): boolean {
    return isComplete(this.options.dir);
  }

  /** Where SteamCMD puts a downloaded Workshop item. */
  modDir(id: string): string {
    return path.join(this.options.serverDir, 'steamapps', 'workshop', 'content', GAME_APP, id);
  }

  /** Build id of the installed server, null when it is not installed. */
  installedBuild(): string | null {
    const build = lookup(this.readAcf(path.join('steamapps', `appmanifest_${SERVER_APP}.acf`)), 'AppState', 'buildid');
    return typeof build === 'string' ? build : null;
  }

  /** Downloaded Workshop items: id → the item's update time (unix seconds) at download. */
  installedMods(): Map<string, number> {
    const items = lookup(this.readAcf(path.join('steamapps', 'workshop', `appworkshop_${GAME_APP}.acf`)), 'AppWorkshop', 'WorkshopItemsInstalled');
    const installed = new Map<string, number>();
    if (typeof items !== 'object') return installed;
    for (const [id, item] of Object.entries(items)) {
      const updated = Number(lookup(item, 'timeupdated'));
      if (Number.isFinite(updated)) installed.set(id, updated);
    }
    return installed;
  }

  /** The latest public build of the server, asked anonymously. */
  async latestBuild(): Promise<string> {
    const output = await this.run([['login', 'anonymous'], ['app_info_update', '1'], ['app_info_print', SERVER_APP], ['quit']], {
      idleMs: IDLE_MS.info,
      logged: false,
    });
    return parseLatestBuild(output);
  }

  /**
   * Signs in with the given account and nothing else, to check it before it is saved. Throws
   * with Steam's reason when the login fails. Installs SteamCMD first when it is missing, which
   * `progress` hears about like about the login itself.
   */
  async checkLogin(account: SteamCredentials, progress?: (event: SteamEvent) => void): Promise<void> {
    // Not streamed into the log: these credentials are not saved yet, so nothing would hide them.
    const output = await this.run([this.login(account), ['quit']], {
      idleMs: IDLE_MS.login,
      idleMessage: 'Steam did not answer in time. Does the account wait for a Steam Guard code, or is Steam unreachable?',
      logged: false,
      progress,
    });
    const failure = failureOf(output);
    if (failure === GUARD_STOPPED) {
      throw new SteamGuardRequired(
        account.guardCode
          ? 'Steam did not accept the Steam Guard code. Enter the newest code: from the latest e-mail Steam sent, or from the authenticator app.'
          : 'Steam Guard is on for this account. Enter the code Steam e-mailed you just now, or the one your authenticator app shows.',
      );
    }
    if (failure) throw new Error(failure);
    if (/Logging in user .*\.\.\.OK|Waiting for user info\.\.\.OK/.test(output)) return;
    const reason = /FAILED \((.+?)\)/.exec(output)?.[1];
    throw new Error(`Steam login failed: ${reason ?? 'Steam gave no reason'}`);
  }

  /** Brings the server (when asked) and the given Workshop items up to date in one Steam session. */
  async update({ game, modIds }: UpdateRequest, { progress, signal }: UpdateOptions = {}): Promise<void> {
    if (!game && modIds.length === 0) return;
    if (!this.configured) throw new Error('No Steam account is set. Add one under Config → Access & permissions.');

    let pending = modIds;
    // Keep each pre-download snapshot across retries, including when SteamCMD wrote some files
    // during an incomplete attempt. Notification failures must not interfere with downloading.
    const observers = new Map<string, (() => void) | undefined>();
    const observe = (id: string, task: () => (() => void) | void) => {
      try {
        return task();
      } catch (error) {
        this.log.push('manager', `Economy files for mod ${id} could not be checked: ${messageOf(error)}`);
      }
    };
    for (let attempt = 1; attempt <= MOD_ATTEMPTS; attempt++) {
      const withGame = game && attempt === 1;
      if (attempt > 1) progress?.({ kind: 'attempt', attempt, attempts: MOD_ATTEMPTS });
      const commands = [
        ['force_install_dir', this.options.serverDir],
        this.login(this.options.credentials()),
        ...(withGame ? [['app_update', SERVER_APP]] : []),
        ...pending.map((id) => ['workshop_download_item', GAME_APP, id]),
        ['quit'],
      ];
      await this.run(commands, {
        idleMs: IDLE_MS.download,
        keepMission: withGame,
        progress,
        signal,
        before: () => {
          if (!this.options.watchModDownload) return;
          const installed = this.installedMods();
          for (const id of pending) {
            if (!observers.has(id)) observers.set(id, observe(id, () => this.options.watchModDownload!(id, !installed.has(id))) ?? undefined);
          }
        },
        after: (output) => {
          const failure = failureOf(output);
          if (failure) throw new Error(failure);

          // A completed mod may be followed by a failed one. Report only those that SteamCMD
          // confirmed, once per mod, with the freshly downloaded files and restored mission.
          const done = new Set([...output.matchAll(/Success\. Downloaded item (\d+)/g)].map((match) => match[1]));
          pending = pending.filter((id) => {
            if (!done.has(id)) return true;
            const notify = observers.get(id);
            if (notify) observe(id, notify);
            observers.delete(id);
            return false;
          });
          if (withGame && !new RegExp(`Success! App '${SERVER_APP}' (fully installed|already up to date)`).test(output)) {
            const reason = new RegExp(`Failed to install app '${SERVER_APP}' \\((.+?)\\)`).exec(output)?.[1];
            throw new Error(`Server update failed: ${reason ?? 'see the Steam log'}`);
          }
        },
      });

      // Large Workshop items regularly time out; SteamCMD resumes them on the next run.
      if (pending.length === 0) return;
      this.log.push('manager', `Mod download incomplete (${pending.join(', ')}), attempt ${attempt}/${MOD_ATTEMPTS}`);
    }
    throw new Error(`Mod download failed: ${pending.join(', ')}`);
  }

  private login(account: SteamCredentials): string[] {
    const problem = steamAccountProblem(account);
    if (problem) throw new Error(problem);
    return ['login', account.username, account.password, ...(account.guardCode ? [account.guardCode] : [])];
  }

  private readAcf(relative: string) {
    try {
      return parseKeyValues(fs.readFileSync(path.join(this.options.serverDir, relative), 'utf8'));
    } catch {
      return undefined;
    }
  }

  /**
   * Runs SteamCMD with these commands once all earlier runs are done. The output streams into the
   * log when `logged`; `progress` hears the steps in it either way, never the lines. SteamCMD never
   * prompts: it fails instead, e.g. at a Steam Guard code. With `keepMission`, the mission folder is
   * set aside only while this run itself goes, not while it waits for the runs before it. A run
   * whose `signal` is aborted while it waits never starts.
   */
  private run(commands: string[][], { idleMs, idleMessage, logged = true, keepMission = false, progress, signal, before, after }: RunOptions): Promise<string> {
    const execute = async () => {
      const script = ['@NoPromptForPassword 1', ...commands.map(scriptLine)];
      const log = (line: string) => this.log.push('steam', line);
      const onLine = (line: string) => {
        if (logged) log(line);
        const step = progress && parseSteamLine(line);
        if (step) progress(step);
      };
      if (this.options.exec) {
        const output = await this.options.exec(script, signal);
        output.split('\n').forEach(onLine);
        return output;
      }
      if (!this.installed) {
        this.log.push('manager', 'Installing SteamCMD');
        progress?.({ kind: 'install' });
      }
      await installSteamCmd(this.options.dir, TARBALL, log);
      fs.mkdirSync(this.options.homeDir, { recursive: true });
      fs.mkdirSync(this.options.serverDir, { recursive: true });
      // The script holds the password: in the manager's own temporary folder, readable only by it.
      const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'steamcmd-'));
      const file = path.join(temp, 'commands.txt');
      try {
        fs.writeFileSync(file, `${script.join('\n')}\n`, { mode: 0o600 });
        return await runProcess(path.join(this.options.dir, 'steamcmd.sh'), ['+runscript', file], {
          env: { ...process.env, HOME: this.options.homeDir },
          idleMs,
          idleMessage:
            idleMessage ??
            `SteamCMD gave no output for ${idleMs / 60_000} minutes and was stopped. Steam may be unreachable, or the account waits for a Steam Guard code.`,
          signal,
          onLine,
        });
      } finally {
        fs.rmSync(temp, { recursive: true, force: true });
      }
    };
    const task = async () => {
      signal?.throwIfAborted();
      before?.();
      const output = await (keepMission ? this.options.keepMission(execute) : execute());
      after?.(output);
      return output;
    };
    const result = this.queue.then(task, task);
    this.queue = result.catch(() => {});
    return result;
  }
}
