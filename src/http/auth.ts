import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { HttpError } from '../errors.js';
import { writeSecretFile } from '../secrets.js';
import type { Principal, UserStore } from '../users.js';

const COOKIE = 'dzm_session';
const MAX_AGE_S = 30 * 24 * 3600;
const WINDOW_MS = 5 * 60_000;
/** Wrong passwords per client address and name within five minutes */
const CLIENT_LIMIT = 10;
/** Wrong passwords from all clients together: a ceiling for an attack from many addresses */
const GLOBAL_LIMIT = 100;
/** Past this many tracked addresses, the expired ones are swept out */
const SWEEP_AT = 1000;

/**
 * At most `limit` attempts per key within five minutes. An attempt is taken before the work it
 * guards, so parallel requests cannot slip through while that work is awaited.
 */
export class RateLimit {
  private readonly attempts = new Map<string, number[]>();

  constructor(private readonly limit: number) {}

  /** Takes an attempt for `key`; throws once the limit is reached. */
  take(key = ''): void {
    const now = Date.now();
    if (this.attempts.size > SWEEP_AT) this.sweep(now);
    const times = (this.attempts.get(key) ?? []).filter((time) => now - time < WINDOW_MS);
    if (times.length >= this.limit) throw new HttpError(429, 'Too many attempts, try again in a few minutes');
    times.push(now);
    this.attempts.set(key, times);
  }

  /** Gives back an attempt that turned out to be fine. */
  refund(key = ''): void {
    const times = this.attempts.get(key);
    times?.pop();
    if (times?.length === 0) this.attempts.delete(key);
  }

  private sweep(now: number): void {
    for (const [key, times] of this.attempts) {
      if (times.every((time) => now - time >= WINDOW_MS)) this.attempts.delete(key);
    }
  }
}

const sha256 = (value: string) => createHash('sha256').update(value).digest();

interface AuthOptions {
  /** Random signing secret in the manager's secrets volume, created on first use */
  keyFile: string;
  /** UI_PASSWORD, empty when unset. Mixed into the signing key, so changing it ends all sessions. */
  envPassword: string;
  users: UserStore;
  /** The first-run setup is open to anyone: not done yet and no built-in owner to do it */
  setupOpen: () => boolean;
  /** The manager log: the setup code and a reached login limit go there */
  log: (text: string) => void;
}

/**
 * Login with a stateless session cookie (`expiry.session.name.signature`). Sessions survive
 * manager restarts and end when the user's session id is replaced: on a new password or role, on
 * "sign out everywhere", and when the user is removed. While the first-run setup is open to
 * anyone, it also holds the setup code that proves access to the manager's log.
 */
export class Auth {
  private readonly key: Buffer;
  private readonly perClient = new RateLimit(CLIENT_LIMIT);
  private readonly overall = new RateLimit(GLOBAL_LIMIT);
  /** When the overall limit was last reported, so an attack is one log line per window */
  private overallReported = 0;
  private setupCode: string | null = null;

  constructor(private readonly options: AuthOptions) {
    this.key = this.loadKey();
    this.announceSetupCode();
  }

  /** Whether the first-run setup is open to anyone, and so needs the setup code. */
  get setupOpen(): boolean {
    return this.options.setupOpen();
  }

  /**
   * The user with this name and password, null otherwise. Wrong attempts are limited per client
   * address and name, so one name under attack does not lock out the others behind the same proxy,
   * and for all clients together with a higher ceiling.
   */
  async authenticate(name: string, password: string, client: string): Promise<Principal | null> {
    const key = `${client}\n${name.trim().toLowerCase()}`;
    this.perClient.take(key);
    try {
      this.overall.take();
    } catch (error) {
      this.perClient.refund(key);
      if (Date.now() - this.overallReported >= WINDOW_MS) {
        this.overallReported = Date.now();
        this.options.log(`Sign-ins refused for a few minutes: ${GLOBAL_LIMIT} wrong passwords within five minutes`);
      }
      throw error;
    }
    const user = await this.options.users.authenticate(name, password);
    if (user) {
      this.perClient.refund(key);
      this.overall.refund();
    }
    return user;
  }

  /**
   * Prints the setup code to the manager log while the setup is open, creating it the first time:
   * only who can read the log can do the setup.
   */
  announceSetupCode(): void {
    if (!this.setupOpen) return;
    this.setupCode ??= randomBytes(5).toString('hex');
    this.options.log(`Setup code: ${this.setupCode} (the setup wizard asks for it)`);
  }

  /** Refuses a wrong setup code while the setup is open; once it is done, the code is gone. */
  checkSetupCode(code: string | undefined): void {
    if (!this.setupOpen) {
      this.setupCode = null;
      return;
    }
    const given = (code ?? '').trim().toLowerCase();
    if (!this.setupCode || !timingSafeEqual(sha256(given), sha256(this.setupCode))) {
      throw new HttpError(403, 'Wrong setup code. It is printed in the manager log.');
    }
  }

  /** Set-Cookie value of a new session of the user. */
  issue(user: Principal, secure: boolean): string {
    const value = `${Math.floor(Date.now() / 1000) + MAX_AGE_S}.${user.session}.${user.name}`;
    return this.cookie(`${value}.${this.sign(value)}`, MAX_AGE_S, secure);
  }

  /** Set-Cookie value that removes the session cookie from this browser. */
  logout(secure: boolean): string {
    return this.cookie('', 0, secure);
  }

  /** The user the session cookie belongs to, while the session is valid. */
  user(cookieHeader: string | undefined): Principal | null {
    const token = cookieHeader
      ?.split(';')
      .map((part) => part.trim().split('='))
      .find(([name]) => name === COOKIE)?.[1];
    const parts = token?.split('.') ?? [];
    if (parts.length < 4) return null;
    const signature = parts.pop()!;
    const value = parts.join('.');
    const [expires, session, ...name] = parts;
    const expected = Buffer.from(this.sign(value));
    const given = Buffer.from(signature);
    if (given.length !== expected.length || !timingSafeEqual(given, expected) || !(Number(expires) * 1000 >= Date.now())) return null;
    const user = this.options.users.find(name.join('.'));
    return user && user.session === session ? user : null;
  }

  private loadKey(): Buffer {
    const { keyFile, envPassword } = this.options;
    if (!fs.existsSync(keyFile)) writeSecretFile(keyFile, randomBytes(32).toString('hex'));
    return createHmac('sha256', fs.readFileSync(keyFile, 'utf8').trim()).update(`dzm-session:${envPassword}`).digest();
  }

  private sign(value: string): string {
    return createHmac('sha256', this.key).update(value).digest('hex');
  }

  private cookie(value: string, maxAge: number, secure: boolean): string {
    return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
  }
}
