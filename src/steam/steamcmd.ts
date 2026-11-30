import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { LogBus } from '../logs.js';
import { lookup, parseKeyValues, readBlock } from './acf.js';

const SERVER_APP = '223350';
const GAME_APP = '221100';
const TARBALL = 'https://steamcdn-a.akamaihd.net/client/installer/steamcmd_linux.tar.gz';
const MOD_ATTEMPTS = 3;
/** A login check that takes longer hangs, e.g. at a Steam Guard prompt. */
const LOGIN_TIMEOUT_MS = 3 * 60_000;

const FAILURES: [RegExp, string][] = [
  [/Invalid Password/i, 'Steam login failed: wrong account name or password'],
  [/Steam Guard|Two-factor|Account Logon Denied|Auth Code/i, 'Steam login failed: Steam Guard is switched on for this account'],
  [/Rate Limit Exceeded/i, 'Steam login failed: too many attempts, try again later'],
  [/No subscription/i, 'The Steam account does not own the required app'],
];

export interface SteamCredentials {
  username: string;
  password: string;
}

export interface SteamOptions {
  dir: string;
  homeDir: string;
  serverDir: string;
  /** The Steam account, asked for at every use */
  credentials: () => SteamCredentials;
  /** Replaces the SteamCMD process, for tests: gets the arguments, resolves with the output. */
  exec?: (args: string[]) => Promise<string>;
}

/** The problem SteamCMD reports in its output, null when there is none. */
const failureOf = (output: string) => FAILURES.find(([pattern]) => pattern.test(output))?.[1] ?? null;

export interface UpdateRequest {
  /** Update the game server. It is installed regardless when it is missing. */
  game: boolean;
  modIds: string[];
}

/** The latest public build of the server in `app_info_print` output. */
export function parseLatestBuild(output: string): string {
  const app = readBlock(output, SERVER_APP) ?? undefined;
  const build = lookup(app, 'depots', 'branches', 'public', 'buildid') ?? lookup(app, 'branches', 'public', 'buildid');
  if (typeof build !== 'string' || !/^\d+$/.test(build)) throw new Error('Steam did not report the latest game build');
  return build;
}

/** Installs and updates the DayZ server and Workshop mods through SteamCMD, one SteamCMD process at a time. */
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
    return fs.existsSync(this.executable);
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
    return parseLatestBuild(await this.run(['+login', 'anonymous', '+app_info_update', '1', '+app_info_print', SERVER_APP, '+quit'], false));
  }

  /**
   * Signs in with the given account and nothing else, to check it before it is saved. Throws
   * with Steam's reason when the login fails. Installs SteamCMD first when it is missing.
   */
  async checkLogin({ username, password }: SteamCredentials): Promise<void> {
    // Not streamed into the log: these credentials are not saved yet, so nothing would hide them.
    const output = await this.run(['+login', username, password, '+quit'], false, LOGIN_TIMEOUT_MS);
    const failure = failureOf(output);
    if (failure) throw new Error(failure);
    if (/Logging in user .*\.\.\.OK|Waiting for user info\.\.\.OK/.test(output)) return;
    const reason = /FAILED \((.+?)\)/.exec(output)?.[1];
    throw new Error(`Steam login failed: ${reason ?? 'Steam gave no reason'}`);
  }

  /**
   * Brings the server (when asked or missing) and the given Workshop items up to date in one Steam
   * session. `progress` hears about retries.
   */
  async update(request: UpdateRequest, progress?: (step: string) => void): Promise<void> {
    const game = request.game || this.installedBuild() === null;
    if (!game && request.modIds.length === 0) return;
    if (!this.configured) throw new Error('No Steam account is set. Add one under Config → Server → Accounts.');

    let pending = request.modIds;
    for (let attempt = 1; attempt <= MOD_ATTEMPTS; attempt++) {
      const withGame = game && attempt === 1;
      if (attempt > 1) progress?.(`Downloading mods (attempt ${attempt}/${MOD_ATTEMPTS})`);
      const { username, password } = this.options.credentials();
      const output = await this.run([
        '+force_install_dir', this.options.serverDir,
        '+login', username, password,
        ...(withGame ? ['+app_update', SERVER_APP] : []),
        ...pending.flatMap((id) => ['+workshop_download_item', GAME_APP, id]),
        '+quit',
      ]);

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

  private readAcf(relative: string) {
    try {
      return parseKeyValues(fs.readFileSync(path.join(this.options.serverDir, relative), 'utf8'));
    } catch {
      return undefined;
    }
  }

  /** Runs SteamCMD once all earlier runs are done. */
  private run(args: string[], logged = true, timeoutMs?: number): Promise<string> {
    const task = async () => {
      if (this.options.exec) return this.options.exec(args);
      await this.ensureInstalled();
      fs.mkdirSync(this.options.homeDir, { recursive: true });
      fs.mkdirSync(this.options.serverDir, { recursive: true });
      return this.spawn(this.executable, args, logged, timeoutMs);
    };
    const result = this.queue.then(task, task);
    this.queue = result.catch(() => {});
    return result;
  }

  private async ensureInstalled(): Promise<void> {
    if (fs.existsSync(this.executable)) return;
    this.log.push('manager', 'Installing SteamCMD');
    fs.mkdirSync(this.options.dir, { recursive: true });
    await this.spawn('sh', ['-c', `curl -fsSL ${TARBALL} | tar -xz -C "${this.options.dir}"`], true);
    if (!fs.existsSync(this.executable)) throw new Error('SteamCMD could not be installed');
  }

  private get executable(): string {
    return path.join(this.options.dir, 'steamcmd.sh');
  }

  /**
   * Runs a command and resolves with all of its output, streaming it into the log when `logged`.
   * Killed and rejected after `timeoutMs`, when given.
   */
  private spawn(command: string, args: string[], logged: boolean, timeoutMs?: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const lines: string[] = [];
      const child = spawn(command, args, {
        env: { ...process.env, HOME: this.options.homeDir },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let timedOut = false;
      const timer = timeoutMs
        ? setTimeout(() => {
            timedOut = true;
            child.kill('SIGKILL');
          }, timeoutMs)
        : undefined;
      if (logged) {
        this.log.pipe('steam', child.stdout, (line) => lines.push(line));
        this.log.pipe('steam', child.stderr, (line) => lines.push(line));
      } else {
        child.stdout.on('data', (chunk: Buffer) => lines.push(chunk.toString()));
        child.stderr.resume();
      }
      child.once('error', reject);
      child.once('close', () => {
        clearTimeout(timer);
        if (timedOut) reject(new Error('Steam did not answer in time. Is Steam Guard switched off for this account?'));
        else resolve(lines.join(logged ? '\n' : ''));
      });
    });
  }
}
