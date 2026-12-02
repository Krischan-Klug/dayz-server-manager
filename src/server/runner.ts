import { setTimeout as sleep } from 'node:timers/promises';
import { HttpError } from '../errors.js';
import { messageOf } from '../shared/format.js';

/** How a game process ended. Times are ISO strings from the runner's clock. */
export interface GameExit {
  /** Both null when the end is not known: the server container lost the process with itself */
  code: number | null;
  signal: string | null;
  at: string;
  /** The `startedAt` of the run that ended: it names the run */
  startedAt: string;
}

export interface RunnerStatus {
  running: boolean;
  pid: number | null;
  startedAt: string | null;
  /** The last exit, null when nothing has run yet */
  exit: GameExit | null;
  /** The runner is shutting down */
  stopping: boolean;
}

/** Load of the game process and the memory it may use. */
export interface RunnerStats {
  /** Percent of one core over the last seconds, may exceed 100; null while no game runs */
  cpu: number | null;
  /** Resident bytes; null while no game runs */
  memory: number | null;
  /** The `server` container's memory limit, else the machine's memory */
  memoryTotal: number;
}

export type StopSignal = 'SIGTERM' | 'SIGKILL';

export interface RunnerListener {
  /** The runner is reachable (again). `status` is its state at that moment; events it missed follow. */
  connected(status: RunnerStatus): void;
  /** The runner is not reachable. Reported once per outage, also when it never was reachable. */
  disconnected(reason: string): void;
  /** A line of the game's output and when it was written */
  line(text: string, at: string): void;
  exit(exit: GameExit): void;
  /** The runner is shutting down and stops the process on its own unless it ends first. */
  stopping(): void;
}

/** Runs the DayZ server process on the manager's behalf, so the game outlives manager restarts. */
export interface Runner {
  readonly reachable: boolean;
  status(): Promise<RunnerStatus>;
  start(args: string[]): Promise<RunnerStatus>;
  stop(signal: StopSignal): Promise<void>;
  stats(): Promise<RunnerStats>;
  /** Follows the runner until `close`, reconnecting quietly. */
  watch(listener: RunnerListener): void;
  close(): void;
}

const REQUEST_MS = 10_000;
/** The runner pings every 15 s; a stream that stays silent longer is dead. */
const IDLE_MS = 45_000;

interface RunnerOptions {
  /** Base URL of the runner, e.g. http://server:8090 */
  url: string;
  token: string;
  /** Pause between connection attempts */
  retryMs?: number;
}

/** The client of the runner (`runner/runner.mjs` in the `server` container): HTTP for commands, Server-Sent Events for output. */
export class RunnerClient implements Runner {
  reachable = false;

  private listener?: RunnerListener;
  private abort?: AbortController;
  private closed = false;
  /** Id of the last event received, to resume without gaps or duplicates */
  private lastId = 0;

  constructor(private readonly options: RunnerOptions) {}

  status(): Promise<RunnerStatus> {
    return this.request('GET', '/status');
  }

  start(args: string[]): Promise<RunnerStatus> {
    return this.request('POST', '/start', { args });
  }

  async stop(signal: StopSignal): Promise<void> {
    await this.request('POST', '/stop', { signal });
  }

  stats(): Promise<RunnerStats> {
    return this.request('GET', '/stats');
  }

  watch(listener: RunnerListener): void {
    this.listener = listener;
    void this.follow();
  }

  close(): void {
    this.closed = true;
    this.abort?.abort();
  }

  private get headers(): Record<string, string> {
    return { authorization: `Bearer ${this.options.token}` };
  }

  private async request<T>(method: string, route: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await fetch(new URL(route, this.options.url), {
        method,
        headers: body === undefined ? this.headers : { ...this.headers, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_MS),
      });
    } catch {
      throw new HttpError(503, `The server container is not reachable at ${this.options.url}`);
    }
    const data = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) throw new HttpError(response.status, `Server container: ${data.error ?? `HTTP ${response.status}`}`);
    return data as T;
  }

  /** Keeps an event stream open, reconnecting after every failure until closed. */
  private async follow(): Promise<void> {
    let reported = false;
    while (!this.closed) {
      try {
        await this.stream(await this.status());
        throw new Error('The server container closed the connection');
      } catch (error) {
        if (this.closed) return;
        if (this.reachable || !reported) this.listener?.disconnected(messageOf(error));
        this.reachable = false;
        reported = true;
      }
      await sleep(this.options.retryMs ?? 3000);
    }
  }

  /** Reads the event stream until it ends. */
  private async stream(status: RunnerStatus): Promise<void> {
    const abort = new AbortController();
    this.abort = abort;
    const idle = setTimeout(() => abort.abort(new Error('The server container stopped responding')), IDLE_MS);
    try {
      const response = await fetch(new URL(`/events?after=${this.lastId}`, this.options.url), { headers: this.headers, signal: abort.signal });
      if (!response.ok || !response.body) throw new Error(`Server container: HTTP ${response.status}`);
      this.reachable = true;
      this.listener?.connected(status);

      let buffer = '';
      for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
        idle.refresh();
        buffer += chunk;
        for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
          this.dispatch(buffer.slice(0, end));
          buffer = buffer.slice(end + 2);
        }
      }
    } finally {
      clearTimeout(idle);
    }
  }

  /** Handles one Server-Sent Event. Lines starting with `:` are pings. */
  private dispatch(block: string): void {
    const fields = new Map<string, string>();
    for (const line of block.split('\n')) {
      const colon = line.indexOf(':');
      if (colon > 0) fields.set(line.slice(0, colon), line.slice(colon + 1).trimStart());
    }
    const id = Number(fields.get('id'));
    if (!id) return;
    this.lastId = id;
    const data = JSON.parse(fields.get('data') ?? '{}') as { text?: string } & GameExit;
    switch (fields.get('event')) {
      case 'line':
        return this.listener?.line(data.text ?? '', data.at);
      case 'exit':
        return this.listener?.exit({ code: data.code, signal: data.signal, at: data.at, startedAt: data.startedAt });
      case 'stopping':
        return this.listener?.stopping();
    }
  }
}
