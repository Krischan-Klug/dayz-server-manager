import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { tempName } from './atomic.js';
import { MIN_PASSWORD_LENGTH } from './shared/roles.js';

/** Secrets from the environment and those shared with the runner. Those of the accounts live in the AccountStore. */
interface EnvSecrets {
  rconPassword: string;
  /** UI_PASSWORD, the password of the built-in owner; empty when there is none */
  uiPassword: string;
  /** Authenticates the manager to the runner in the server container */
  runnerToken: string;
}

export interface Ports {
  game: number;
  query: number;
  rcon: number;
}

interface Env {
  port: number;
  ports: Ports;
  /** TRUST_PROXY: which proxies may tell the client's address, as Fastify's `trustProxy` takes it */
  trustProxy: boolean | number | string;
  /** COOKIE_SECURE: always mark the session cookie Secure, not only when the proxy reports HTTPS */
  secureCookies: boolean;
  /** ALLOW_PRIVATE_HOOKS: hooks may post to this machine and private networks */
  allowPrivateHooks: boolean;
  /** The runner in the server container, which runs the game process */
  runnerUrl: string;
  /** The data volume */
  dataDir: string;
  /** DayZ server installation */
  serverDir: string;
  /** SteamCMD, in the manager-only Steam volume: the manager runs it, so the game must not be able to change it */
  steamcmdDir: string;
  /** SteamCMD's home folder with its saved Steam login, in the manager-only Steam volume */
  steamHomeDir: string;
  backupsDir: string;
  /** The instance's content: content.yaml */
  contentDir: string;
  packagesDir: string;
  stagingDir: string;
  instanceFile: string;
  /** Event history, JSON lines */
  eventsFile: string;
  /** Players who have been on the server */
  playersFile: string;
  /** Samples of the server's load, JSON lines */
  metricsFile: string;
  /** `secrets.json`, the accounts: Steam, Steam Web API key, admin password. In the manager-only volume. */
  accountsFile: string;
  /** The manager's users with their password hashes. In the manager-only volume. */
  usersFile: string;
  /** Signing secret of the session cookies. In the manager-only volume. */
  sessionKeyFile: string;
  /** Outgoing hooks; their URLs carry tokens. In the manager-only volume. */
  hooksFile: string;
  /** Crash reports, Markdown */
  crashesDir: string;
  uiDir: string;
  secrets: EnvSecrets;
}

/**
 * `SERVER_PORTS` is the published UDP range of the game, starting with the game port. `QUERY_PORT`
 * is the Steam query port; the game's default 27016 is what launchers and LAN discovery look for.
 */
function parsePorts(range: string, queryPort: string): Ports {
  const [game, last] = range.split('-').map(Number);
  const query = Number(queryPort);
  if (!game || !last || last <= game) throw new Error(`SERVER_PORTS is invalid: ${range}`);
  if (!Number.isInteger(query) || query <= 0 || (query >= game && query <= last + 1)) throw new Error(`QUERY_PORT is invalid: ${queryPort}`);
  // RCon is only used between the two containers and sits right after the published range.
  return { game, query, rcon: last + 1 };
}

/** UI_PASSWORD signs in an owner, so it needs at least the length of every user's password. */
function checkUiPassword(password: string): string {
  if (password && password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`UI_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters: it signs in as owner. Set a longer one in .env, or none.`);
  }
  return password;
}

/**
 * BattlEye silently ignores RCon logins with a password longer than 32 characters, the password
 * goes over the wire as ASCII, and beserver_x64.cfg ends a value at a space.
 */
function checkRconPassword(password: string, source: string): string {
  if (!/^[\x21-\x7e]{1,32}$/.test(password)) {
    throw new Error(`${source} must be 1 to 32 ASCII characters without spaces: BattlEye ignores longer passwords and cannot use others`);
  }
  return password;
}

/** TRUST_PROXY: empty or `false` trusts no proxy, `true` every one, a number that many hops, else a list of addresses. */
function parseTrustProxy(value: string): boolean | number | string {
  if (value === '' || value === 'false') return false;
  if (value === 'true') return true;
  return /^\d+$/.test(value) ? Number(value) : value;
}

/**
 * Reads a secret kept in the data volume, creating it with `bytes` random bytes in hex when
 * missing. The file appears atomically with its content, since the runner may create the same
 * file at the same time. Keep this in step with `readOrCreateSecret` in `runner/runner.mjs`: both
 * must create the runner token alike.
 */
function readOrCreateSecret(file: string, bytes: number): string {
  if (!fs.existsSync(file)) {
    const temp = tempName(file);
    fs.writeFileSync(temp, randomBytes(bytes).toString('hex'), { mode: 0o600 });
    try {
      fs.linkSync(temp, file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }
  return fs.readFileSync(file, 'utf8').trim();
}

/** Random bytes of the runner token, as the runner creates it */
const RUNNER_TOKEN_BYTES = 32;
/** 32 hex characters: BattlEye silently ignores RCon logins with a longer password. */
const RCON_PASSWORD_BYTES = 16;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const dataDir = source.DATA_DIR ?? '/data';
  // The manager's own secrets live in a volume the server container, and so the game, cannot see.
  const secretsDir = source.SECRETS_DIR ?? '/secrets';
  // So does SteamCMD: a program the manager runs must not be one the game can replace.
  const steamDir = source.STEAM_DIR ?? '/steam';

  return {
    port: Number(source.PORT ?? 8080),
    ports: parsePorts(source.SERVER_PORTS ?? '2302-2305', source.QUERY_PORT ?? '27016'),
    trustProxy: parseTrustProxy(source.TRUST_PROXY ?? ''),
    secureCookies: source.COOKIE_SECURE === 'true',
    allowPrivateHooks: source.ALLOW_PRIVATE_HOOKS === 'true',
    runnerUrl: source.RUNNER_URL ?? 'http://server:8090',
    dataDir,
    serverDir: path.join(dataDir, 'server'),
    steamcmdDir: path.join(steamDir, 'steamcmd'),
    steamHomeDir: path.join(steamDir, 'home'),
    backupsDir: path.join(dataDir, 'backups'),
    contentDir: path.join(dataDir, 'content'),
    packagesDir: path.join(dataDir, 'packages'),
    stagingDir: path.join(dataDir, 'staging'),
    instanceFile: path.join(dataDir, 'instance.yaml'),
    eventsFile: path.join(dataDir, 'events.jsonl'),
    playersFile: path.join(dataDir, 'players.json'),
    metricsFile: path.join(dataDir, 'metrics.jsonl'),
    accountsFile: path.join(secretsDir, 'secrets.json'),
    usersFile: path.join(secretsDir, 'users.json'),
    sessionKeyFile: path.join(secretsDir, 'session-key'),
    hooksFile: path.join(secretsDir, 'hooks.json'),
    crashesDir: path.join(dataDir, 'crashes'),
    uiDir: path.join(import.meta.dirname, 'ui'),
    secrets: {
      // Kept in the volume, so a restarted manager can still talk to the running game.
      rconPassword: source.RCON_PASSWORD
        ? checkRconPassword(source.RCON_PASSWORD, 'RCON_PASSWORD')
        : checkRconPassword(readOrCreateSecret(path.join(dataDir, 'rcon-password'), RCON_PASSWORD_BYTES), 'The rcon-password file in the data volume'),
      uiPassword: checkUiPassword(source.UI_PASSWORD ?? ''),
      runnerToken: readOrCreateSecret(path.join(dataDir, 'runner-token'), RUNNER_TOKEN_BYTES),
    },
  };
}
