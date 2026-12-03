import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { LogBus } from '../logs.js';
import { messageOf } from '../shared/format.js';
import { lookup, parseKeyValues, readBlock } from './acf.js';
import { parseSteamLine, type SteamEvent } from './progress.js';

const SERVER_APP = '223350';
const GAME_APP = '221100';
const TARBALL = 'https://steamcdn-a.akamaihd.net/client/installer/steamcmd_linux.tar.gz';
const MOD_ATTEMPTS = 3;

/** Process groups are how a run is ended with everything it started. Windows, where only the tests run, has none. */
const GROUPS = process.platform !== 'win32';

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
/** Characters a value in a SteamCMD script cannot contain: it could end its argument or its line. */
const UNSCRIPTABLE = /["\x00-\x1f\x7f]/;
/** Values written without quotes */
const PLAIN = /^[\w./:-]+$/;

const FAILURES: [RegExp, string][] = [
  [/Invalid Password/i, 'Steam login failed: wrong account name or password'],
  [/Steam Guard|Two-factor|Account Logon Denied|Auth Code/i, 'Steam login failed: Steam Guard is switched on for this account'],
  [/Rate Limit Exceeded/i, 'Steam login failed: too many attempts, try again later'],
  [/No subscription/i, 'The Steam account does not own the required app'],
];

interface SteamCredentials {
  username: string;
  password: string;
}

interface SteamOptions {
  dir: string;
  homeDir: string;
  serverDir: string;
  /** The Steam account, asked for at every use */
  credentials: () => SteamCredentials;
  /** Runs a game install or update so that it cannot replace the current mission folder */
  keepMission: <T>(task: () => Promise<T>) => Promise<T>;
  /** Replaces the SteamCMD process, for tests: gets the script lines and the run's abort signal, resolves with the output. */
  exec?: (script: string[], signal?: AbortSignal) => Promise<string>;
}

/** The problem SteamCMD reports in its output, null when there is none. */
const failureOf = (output: string) => FAILURES.find(([pattern]) => pattern.test(output))?.[1] ?? null;

/** Why SteamCMD cannot use this account, null when it can. */
export function steamAccountProblem({ username, password }: SteamCredentials): string | null {
  if (!STEAM_ACCOUNT_NAME.test(username)) return 'A Steam account name has 3 to 64 letters, digits or _';
  if (!password || UNSCRIPTABLE.test(password)) return 'Steam passwords with " or control characters cannot be passed to SteamCMD';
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
  /** Update the game server. It is installed regardless when it is missing. */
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

interface ProcessOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** Ended and rejected with `idleMessage` after this long without any output */
  idleMs: number;
  idleMessage: string;
  /** Ended and rejected with the signal's reason when aborted */
  signal?: AbortSignal;
  /** Hears every line of output, without colour codes */
  onLine?: (line: string) => void;
  /** Rejects on a non-zero exit code */
  check?: boolean;
}

/**
 * Runs a command and resolves with its output lines. A process that falls silent for `idleMs`, or
 * whose `signal` is aborted, is ended, the one way for both: with everything it started. The
 * command runs in a process group of its own and the whole group is killed, since `steamcmd.sh`
 * runs the SteamCMD binary as a child that would outlive the script, hold the output open and
 * overlap with the next run. The promise settles only once the output is closed, which is once
 * nothing of the run is left.
 */
export function runProcess(command: string, args: string[], options: ProcessOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const { signal } = options;
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const lines: string[] = [];
    const child = spawn(command, args, { cwd: options.cwd, env: options.env, stdio: ['ignore', 'pipe', 'pipe'], detached: GROUPS });
    /** Why the run was ended, once it was */
    let ended: { reason: unknown } | undefined;
    const end = (reason: unknown) => {
      ended ??= { reason };
      try {
        if (GROUPS && child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        // Nothing of it is left to end.
      }
    };
    const abort = () => end(signal?.reason);
    const timer = setTimeout(() => end(new Error(options.idleMessage)), options.idleMs);
    const settled = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    };
    signal?.addEventListener('abort', abort);
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', () => timer.refresh());
      readline.createInterface({ input: stream }).on('line', (raw) => {
        const line = raw.replace(/\x1b\[[0-9;]*m/g, '');
        lines.push(line);
        options.onLine?.(line);
      });
    }
    child.once('error', (error) => {
      settled();
      reject(error);
    });
    child.once('close', (code) => {
      settled();
      if (ended) reject(ended.reason);
      else if (options.check && code !== 0) reject(new Error(`${path.basename(command)} failed (exit code ${code}): ${lines.at(-1) ?? 'no output'}`));
      else resolve(lines.join('\n'));
    });
  });
}

interface RunOptions extends UpdateOptions {
  idleMs: number;
  idleMessage?: string;
  logged?: boolean;
  keepMission?: boolean;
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
      idleMessage: 'Steam did not answer in time. Is Steam Guard switched off for this account?',
      logged: false,
      progress,
    });
    const failure = failureOf(output);
    if (failure) throw new Error(failure);
    if (/Logging in user .*\.\.\.OK|Waiting for user info\.\.\.OK/.test(output)) return;
    const reason = /FAILED \((.+?)\)/.exec(output)?.[1];
    throw new Error(`Steam login failed: ${reason ?? 'Steam gave no reason'}`);
  }

  /**
   * Brings the server (when asked or missing) and the given Workshop items up to date in one Steam
   * session.
   */
  async update(request: UpdateRequest, { progress, signal }: UpdateOptions = {}): Promise<void> {
    const game = request.game || this.installedBuild() === null;
    if (!game && request.modIds.length === 0) return;
    if (!this.configured) throw new Error('No Steam account is set. Add one under Config → Accounts.');

    let pending = request.modIds;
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
      const output = await this.run(commands, { idleMs: IDLE_MS.download, keepMission: withGame, progress, signal });

      const failure = failureOf(output);
      if (failure) throw new Error(failure);
      if (withGame && !new RegExp(`Success! App '${SERVER_APP}' (fully installed|already up to date)`).test(output)) {
        const reason = new RegExp(`Failed to install app '${SERVER_APP}' \\((.+?)\\)`).exec(output)?.[1];
        throw new Error(`Server update failed: ${reason ?? 'see the Steam log'}`);
      }

      // Large Workshop items regularly time out; SteamCMD resumes them on the next run.
      pending = pending.filter((id) => !output.includes(`Success. Downloaded item ${id}`));
      if (pending.length === 0) return;
      this.log.push('manager', `Mod download incomplete (${pending.join(', ')}), attempt ${attempt}/${MOD_ATTEMPTS}`);
    }
    throw new Error(`Mod download failed: ${pending.join(', ')}`);
  }

  private login(account: SteamCredentials): string[] {
    const problem = steamAccountProblem(account);
    if (problem) throw new Error(problem);
    return ['login', account.username, account.password];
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
  private run(commands: string[][], { idleMs, idleMessage, logged = true, keepMission = false, progress, signal }: RunOptions): Promise<string> {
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
    const task = () => {
      signal?.throwIfAborted();
      return keepMission ? this.options.keepMission(execute) : execute();
    };
    const result = this.queue.then(task, task);
    this.queue = result.catch(() => {});
    return result;
  }
}
