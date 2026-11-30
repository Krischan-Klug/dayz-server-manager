import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Secrets from the environment and those shared with the runner. The accounts live in the SecretStore. */
export interface EnvSecrets {
  rconPassword: string;
  /** UI_PASSWORD, empty when the manager keeps its own UI password */
  uiPassword: string;
  /** Authenticates the manager to the runner in the server container */
  runnerToken: string;
}

export interface Ports {
  game: number;
  query: number;
  rcon: number;
}

export interface Env {
  port: number;
  ports: Ports;
  /** The runner in the server container, which runs the game process */
  runnerUrl: string;
  /** DayZ server installation */
  serverDir: string;
  steamcmdDir: string;
  homeDir: string;
  backupsDir: string;
  /** The instance's content: content.yaml and files/ */
  contentDir: string;
  packagesDir: string;
  stagingDir: string;
  instanceFile: string;
  manifestFile: string;
  /** Event history, JSON lines */
  eventsFile: string;
  /** Accounts: Steam, Steam Web API key, admin password, UI password hash */
  secretsFile: string;
  /** Signing secret of the session cookies */
  sessionKeyFile: string;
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

/**
 * Reads a secret kept in the data volume, creating it when missing. The file appears atomically
 * with its content, since the runner may create the same file at the same time. 32 characters:
 * BattlEye silently ignores RCon logins with a longer password.
 */
function readOrCreateSecret(file: string): string {
  if (!fs.existsSync(file)) {
    const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(temp, randomBytes(16).toString('hex'), { mode: 0o600 });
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

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const dataDir = source.DATA_DIR ?? '/data';

  return {
    port: Number(source.PORT ?? 8080),
    ports: parsePorts(source.SERVER_PORTS ?? '2302-2305', source.QUERY_PORT ?? '27016'),
    runnerUrl: source.RUNNER_URL ?? 'http://server:8090',
    serverDir: path.join(dataDir, 'server'),
    steamcmdDir: path.join(dataDir, 'steamcmd'),
    homeDir: path.join(dataDir, 'home'),
    backupsDir: path.join(dataDir, 'backups'),
    contentDir: path.join(dataDir, 'content'),
    packagesDir: path.join(dataDir, 'packages'),
    stagingDir: path.join(dataDir, 'staging'),
    instanceFile: path.join(dataDir, 'instance.yaml'),
    manifestFile: path.join(dataDir, 'applied-files.json'),
    eventsFile: path.join(dataDir, 'events.jsonl'),
    secretsFile: path.join(dataDir, 'secrets.json'),
    sessionKeyFile: path.join(dataDir, 'session-key'),
    uiDir: path.join(import.meta.dirname, 'ui'),
    secrets: {
      // Kept in the volume, so a restarted manager can still talk to the running game.
      rconPassword: source.RCON_PASSWORD || readOrCreateSecret(path.join(dataDir, 'rcon-password')),
      uiPassword: source.UI_PASSWORD ?? '',
      runnerToken: readOrCreateSecret(path.join(dataDir, 'runner-token')),
    },
  };
}
