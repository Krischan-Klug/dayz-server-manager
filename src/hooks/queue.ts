import { messageOf } from '../errors.js';
import type { Fetch } from '../steam/workshop.js';
import type { Outgoing } from './format.js';

/** Requests waiting per hook; beyond this the oldest is dropped. */
const CAPACITY = 100;
const ATTEMPTS = 3;
const TIMEOUT_MS = 10_000;
/** Pause before the second attempt, doubled for each further one */
const BACKOFF_MS = 1000;
/** The longest wait a 429 can ask for before the request counts as failed */
const MAX_RETRY_AFTER_MS = 60_000;

/** The outcome of a request, after all attempts. */
export interface Sent {
  ok: boolean;
  /** The last HTTP status, null when no answer came */
  status: number | null;
  /** `HTTP 204`, or why it failed */
  detail: string;
  /** The answer's JSON, when it had any */
  body: unknown;
}

export interface QueueOptions {
  fetch: Fetch;
  sleep: (ms: number) => Promise<void>;
  capacity?: number;
}

interface Attempt {
  sent: Sent;
  /** When to try again, null when another attempt would not help */
  retryMs: number | null;
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** The message an error answer carries, as Discord sends it: `{ "message": "Unknown Webhook" }`. */
function answerMessage(body: unknown): string {
  const message = (body as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message ? `: ${message.slice(0, 200)}` : '';
}

/** Discord's `retry_after` (seconds) in the body, else the Retry-After header. */
function retryAfter(response: Response, body: unknown): number {
  const seconds = Number((body as { retry_after?: unknown } | null)?.retry_after ?? response.headers.get('retry-after'));
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : BACKOFF_MS;
}

/** Why a request got no answer; never the URL. */
function failure(error: unknown): string {
  if (error instanceof DOMException && error.name === 'TimeoutError') return `No answer within ${TIMEOUT_MS / 1000} s`;
  const cause = (error as { cause?: unknown }).cause;
  return `Not reachable: ${cause instanceof Error ? cause.message : messageOf(error)}`;
}

async function attempt(request: Outgoing, fetchFn: Fetch, backoff: number): Promise<Attempt> {
  let response: Response;
  try {
    response = await fetchFn(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body,
      // A redirect could lead anywhere; it counts as a failure.
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    return { sent: { ok: false, status: null, detail: failure(error), body: null }, retryMs: backoff };
  }
  const body = parse(await response.text().catch(() => ''));
  const { status } = response;
  if (response.ok) return { sent: { ok: true, status, detail: `HTTP ${status}`, body }, retryMs: null };
  const sent = { ok: false, status, detail: `HTTP ${status}${answerMessage(body)}`, body };
  if (status === 429) {
    const wait = retryAfter(response, body);
    return { sent, retryMs: wait <= MAX_RETRY_AFTER_MS ? wait : null };
  }
  return { sent, retryMs: status >= 500 ? backoff : null };
}

/** Sends a request, up to three attempts: again after no answer, a 5xx or a 429. */
async function deliver(request: Outgoing, { fetch: fetchFn, sleep }: QueueOptions): Promise<Sent> {
  for (let count = 1; ; count++) {
    const { sent, retryMs } = await attempt(request, fetchFn, BACKOFF_MS * 2 ** (count - 1));
    if (retryMs === null || count === ATTEMPTS) return sent;
    await sleep(retryMs);
  }
}

/**
 * The requests of one hook, sent one at a time in order. Never throws: every request resolves
 * with its outcome, also one dropped because too many were waiting.
 */
export class HookQueue {
  private readonly waiting: { request: Outgoing; resolve: (sent: Sent) => void }[] = [];
  private sending = false;

  constructor(private readonly options: QueueOptions) {}

  send(request: Outgoing): Promise<Sent> {
    return new Promise((resolve) => {
      this.waiting.push({ request, resolve });
      if (this.waiting.length > (this.options.capacity ?? CAPACITY)) {
        this.waiting.shift()!.resolve({ ok: false, status: null, detail: 'Dropped: too many requests waiting', body: null });
      }
      void this.drain();
    });
  }

  /** Drops everything waiting, as when the hook is removed. */
  clear(): void {
    for (const { resolve } of this.waiting.splice(0)) resolve({ ok: false, status: null, detail: 'Dropped: the hook was removed', body: null });
  }

  private async drain(): Promise<void> {
    if (this.sending) return;
    this.sending = true;
    try {
      for (let next = this.waiting.shift(); next; next = this.waiting.shift()) next.resolve(await deliver(next.request, this.options));
    } finally {
      this.sending = false;
    }
  }
}
