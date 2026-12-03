// @ts-check
/**
 * Owns the DayZ server process on behalf of the manager, which runs in another container.
 * Deliberately tiny and free of dependencies: its image changes almost never, so rebuilding and
 * restarting the manager leaves the game running.
 *
 * HTTP API, every request with `Authorization: Bearer <token>` (token in `/data/runner-token`):
 *   GET  /status              { running, pid, startedAt, exit: { code, signal, at, startedAt } | null, stopping }
 *   POST /start { args }      starts /data/server/DayZServer; 409 when it is running
 *   POST /stop  { signal }    sends SIGTERM or SIGKILL; 409 when it is not running
 *   GET  /events?after=<id>   Server-Sent Events `line` { text, at }, `exit` { code, signal, at,
 *                             startedAt } and `stopping`, numbered. An exit names its run by the
 *                             `startedAt` that run had. Events after `id` are replayed from a ring
 *                             of the last 2000 first.
 *   GET  /stats               { cpu, memory, memoryTotal } of the game process: cpu in percent
 *                             of one core over the last 5 s, memory resident bytes, both null while
 *                             no game runs; memoryTotal is the container's memory limit, else the
 *                             machine's memory.
 * Without the token:
 *   GET  /health              { ok: true } while the runner answers, whether or not a game runs:
 *                             for the container health check.
 *
 * On SIGTERM it announces `stopping` and gives the manager a minute to shut the game down cleanly,
 * then sends SIGTERM, SIGKILL only once the game still runs 10.5 minutes after the stop began, and exits.
 */
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const DATA_DIR = '/data';
const PORT = 8090;
const RING_SIZE = 2000;
const PING_MS = 15_000;
const BODY_LIMIT = 64 * 1024;
const SIGNALS = ['SIGTERM', 'SIGKILL'];
/** The manager's clean shutdown through RCon comes first; after this, SIGTERM, on which the game also saves and exits. */
const GRACE_MS = 60_000;
/**
 * SIGKILL only this long after the stop began: a kill while the game saves can corrupt the world,
 * and a large world takes minutes. Half a minute after the manager's own kill, which it records as
 * an event, so this one only acts when the manager is gone.
 */
const KILL_AFTER_MS = 10.5 * 60_000;
/** Linux counts CPU time in ticks of 1/100 s (USER_HZ) on every common platform. */
const CLOCK_TICKS = 100;
/** cgroup v2, then v1; a limit that is not set reads `max` or a huge number. */
const MEMORY_LIMITS = ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes'];

/** @typedef {{ code: number | null, signal: string | null, at: string, startedAt: string }} Exit */
/** @typedef {{ id: number, event: 'line' | 'exit' | 'stopping', data: object }} RunnerEvent */
/** @typedef {{ command: string, args: string[] }} Launch */

class RequestError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * Reads a secret shared through the data volume, creating it when missing. The file appears
 * atomically with its content, so the manager and the runner may race to create it. Keep this in
 * step with `readOrCreateSecret` in the manager's `src/env.ts`: both must create the token alike.
 * @param {string} file
 */
function readOrCreateSecret(file) {
  if (!fs.existsSync(file)) {
    const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(temp, randomBytes(32).toString('hex'), { mode: 0o600 });
    try {
      fs.linkSync(temp, file);
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error;
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }
  return fs.readFileSync(file, 'utf8').trim();
}

/** Resolves true when `promise` settles within `ms`. @param {Promise<unknown>} promise @param {number} ms */
async function within(promise, ms) {
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  try {
    return await Promise.race([promise.then(() => true), new Promise((resolve) => (timer = setTimeout(() => resolve(false), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

/** CPU time a process has used, in seconds, from fields 14 and 15 of `/proc/<pid>/stat`. @param {number} pid */
function cpuSeconds(pid) {
  const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  // The name in field 2 may contain spaces and parentheses; the fields after it start at field 3.
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return (Number(fields[11]) + Number(fields[12])) / CLOCK_TICKS;
}

/** Resident memory of a process in bytes, null when unknown. @param {number} pid */
function residentBytes(pid) {
  try {
    const match = /^VmRSS:\s+(\d+) kB/m.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'));
    return match ? Number(match[1]) * 1024 : null;
  } catch {
    return null;
  }
}

/** The memory the game may use: the smallest of the container's limits and the machine's memory. */
function memoryTotal() {
  const limits = MEMORY_LIMITS.map((file) => {
    try {
      return Number(fs.readFileSync(file, 'utf8'));
    } catch {
      return NaN;
    }
  });
  return Math.min(os.totalmem(), ...limits.filter(Number.isFinite));
}

/** @param {http.IncomingMessage} request */
async function readJson(request) {
  let body = '';
  for await (const chunk of request) {
    body += chunk;
    if (body.length > BODY_LIMIT) throw new RequestError(413, 'Request too large');
  }
  try {
    return JSON.parse(body || '{}');
  } catch {
    throw new RequestError(400, 'Invalid JSON');
  }
}

/**
 * @param {object} [options]
 * @param {string} [options.dataDir]
 * @param {Launch} [options.launch] Replaces the server binary. For tests only.
 * @param {number} [options.graceMs] How long a shutdown waits for the manager before it sends SIGTERM.
 * @param {number} [options.killAfterMs] How long after its start a shutdown sends SIGKILL.
 * @param {number} [options.sampleMs] How often the game's CPU time is sampled.
 * @param {(text: string) => void} [options.log] Where the game's output and the runner's own messages go: the container log.
 */
export function createRunner({ dataDir = DATA_DIR, launch, graceMs = GRACE_MS, killAfterMs = KILL_AFTER_MS, sampleMs = 5000, log = console.log } = {}) {
  const serverDir = path.join(dataDir, 'server');
  const homeDir = path.join(dataDir, 'home');
  const binary = launch ?? { command: path.join(serverDir, 'DayZServer'), args: [] };
  const token = Buffer.from(`Bearer ${readOrCreateSecret(path.join(dataDir, 'runner-token'))}`);

  /** @type {import('node:child_process').ChildProcess | undefined} */
  let child;
  /** @type {string | null} */
  let startedAt = null;
  /** @type {Exit | null} */
  let lastExit = null;
  let exited = Promise.resolve();
  let stopping = false;
  /** @type {Promise<void> | undefined} */
  let shuttingDown;

  /** @type {RunnerEvent[]} */
  const ring = [];
  let lastId = 0;
  /** @type {Set<http.ServerResponse>} */
  const followers = new Set();

  /** @param {http.ServerResponse} response @param {RunnerEvent} entry */
  const send = (response, { id, event, data }) => response.write(`id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  /** @param {RunnerEvent['event']} event @param {object} data */
  function emit(event, data) {
    const entry = { id: ++lastId, event, data };
    ring.push(entry);
    if (ring.length > RING_SIZE) ring.shift();
    for (const response of followers) send(response, entry);
  }

  const status = () => ({ running: Boolean(child), pid: child?.pid ?? null, startedAt, exit: lastExit, stopping });

  /**
   * The last sample of the game's CPU time, with the load since the sample before in percent of one core.
   * @type {{ pid: number, seconds: number, at: number, cpu: number | null } | undefined}
   */
  let sample;
  function measure() {
    const pid = child?.pid;
    try {
      if (!pid) throw new Error('No game process');
      const seconds = cpuSeconds(pid);
      const at = performance.now();
      const cpu = sample?.pid === pid ? Math.round(((seconds - sample.seconds) / ((at - sample.at) / 1000)) * 1000) / 10 : null;
      sample = { pid, seconds, at, cpu };
    } catch {
      sample = undefined;
    }
  }

  const stats = () => {
    const pid = child?.pid;
    return {
      cpu: pid && sample?.pid === pid ? sample.cpu : null,
      memory: pid ? residentBytes(pid) : null,
      memoryTotal: memoryTotal(),
    };
  };

  /** @param {string[]} args */
  async function start(args) {
    if (stopping) throw new RequestError(409, 'The server container is shutting down');
    if (child) throw new RequestError(409, 'The server is already running');
    fs.mkdirSync(homeDir, { recursive: true });
    const process_ = spawn(binary.command, [...binary.args, ...args], {
      cwd: serverDir,
      env: { ...process.env, HOME: homeDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child = process_;
    try {
      await new Promise((resolve, reject) => {
        process_.once('spawn', resolve);
        process_.once('error', reject);
      });
    } catch (error) {
      child = undefined;
      throw new RequestError(500, `Could not start the server: ${/** @type {Error} */ (error).message}`);
    }

    startedAt = new Date().toISOString();
    log(`Server started, pid ${process_.pid}`);
    process_.on('error', (error) => log(`Server process: ${error.message}`));
    for (const input of [process_.stdout, process_.stderr]) {
      readline.createInterface({ input }).on('line', (line) => {
        // BattlEye prints its config, password included, when it starts.
        const text = line.replace(/(RConPassword )\S+/, '$1***');
        // The game's output goes to this container's log, and only here.
        log(text);
        // A replay after a manager restart keeps the time the line was written.
        emit('line', { text, at: new Date().toISOString() });
      });
    }
    exited = new Promise((resolve) =>
      process_.once('exit', (code, signal) => {
        // The run's start time names the run: an exit time could equal the next run's start time.
        lastExit = { code, signal, at: new Date().toISOString(), startedAt: /** @type {string} */ (startedAt) };
        child = undefined;
        startedAt = null;
        log(`Server exited (${signal ?? `code ${code}`})`);
        emit('exit', lastExit);
        resolve(undefined);
      }),
    );
  }

  /** @param {unknown} signal */
  function stop(signal) {
    if (typeof signal !== 'string' || !SIGNALS.includes(signal)) throw new RequestError(400, 'signal must be SIGTERM or SIGKILL');
    if (!child) throw new RequestError(409, 'The server is not running');
    child.kill(/** @type {NodeJS.Signals} */ (signal));
  }

  /** @param {http.ServerResponse} response @param {number} after */
  function follow(response, after) {
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }).flushHeaders();
    // An id from before a restart of the runner is ahead of the new numbering: replay everything.
    const from = after > lastId ? 0 : after;
    for (const entry of ring) if (entry.id > from) send(response, entry);
    followers.add(response);
    response.once('close', () => followers.delete(response));
  }

  /** @param {http.IncomingMessage} request @param {http.ServerResponse} response */
  async function handle(request, response) {
    const url = new URL(request.url ?? '/', 'http://runner');
    // The health check of the image has no token and learns nothing but that the runner answers.
    if (request.method === 'GET' && url.pathname === '/health') return reply(response, 200, { ok: true });

    const auth = Buffer.from(request.headers.authorization ?? '');
    if (auth.length !== token.length || !timingSafeEqual(auth, token)) throw new RequestError(401, 'Unauthorized');

    switch (`${request.method} ${url.pathname}`) {
      case 'GET /status':
        return reply(response, 200, status());
      case 'POST /start': {
        const { args } = await readJson(request);
        if (!Array.isArray(args) || !args.every((arg) => typeof arg === 'string')) throw new RequestError(400, 'args must be a list of strings');
        await start(args);
        return reply(response, 200, status());
      }
      case 'POST /stop':
        stop((await readJson(request)).signal);
        return reply(response, 200, status());
      case 'GET /events':
        return follow(response, Number(url.searchParams.get('after') ?? lastId) || 0);
      case 'GET /stats':
        return reply(response, 200, stats());
      default:
        throw new RequestError(404, 'Not found');
    }
  }

  /** @param {http.ServerResponse} response @param {number} code @param {object} body */
  function reply(response, code, body) {
    response.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  }

  const server = http.createServer((request, response) => {
    handle(request, response).catch((error) => {
      const code = error instanceof RequestError ? error.status : 500;
      if (!response.headersSent) reply(response, code, { error: error.message });
      else response.end();
    });
  });
  const ping = setInterval(() => {
    for (const response of followers) response.write(': ping\n\n');
  }, PING_MS);
  const sampler = setInterval(measure, sampleMs);

  async function shutdown() {
    stopping = true;
    log('Shutting down, waiting for the server to stop');
    emit('stopping', {});
    const current = child;
    if (current) {
      // The manager reacts to `stopping` with a clean shutdown through RCon; escalate only after that.
      if (!(await within(exited, graceMs))) current.kill('SIGTERM');
      if (!(await within(exited, killAfterMs - graceMs))) {
        log(`Server still running ${killAfterMs / 60_000} minutes after the stop began, killing it`);
        current.kill('SIGKILL');
      }
      await exited;
    }
    clearInterval(ping);
    clearInterval(sampler);
    for (const response of followers) response.end();
    await new Promise((resolve) => server.close(resolve));
  }

  return {
    /** @param {number} [port] Resolves with the port it listens on. */
    listen: (port = PORT) =>
      new Promise((resolve) => server.listen(port, () => resolve(/** @type {import('node:net').AddressInfo} */ (server.address()).port))),
    /** Stops the server process as described above, then the HTTP server. */
    shutdown: () => (shuttingDown ??= shutdown()),
  };
}

if (import.meta.main) {
  const runner = createRunner();
  await runner.listen();
  console.log(`Runner listening on port ${PORT}`);
  const exit = (/** @type {string} */ signal) => {
    console.log(`${signal} received`);
    void runner.shutdown().then(() => process.exit(0));
  };
  process.on('SIGTERM', () => exit('SIGTERM'));
  process.on('SIGINT', () => exit('SIGINT'));
}
