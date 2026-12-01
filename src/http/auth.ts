import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { HttpError } from '../errors.js';
import { writeSecretFile } from '../secrets.js';
import type { Principal, UserStore } from '../users.js';

const COOKIE = 'dzm_session';
const MAX_AGE_S = 30 * 24 * 3600;
const WINDOW_MS = 5 * 60_000;
/** Wrong passwords per client address within five minutes */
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

export interface AuthOptions {
  /** Random signing secret in the manager's secrets volume, created on first use */
  keyFile: string;
  /** UI_PASSWORD, empty when unset. Mixed into the signing key, so changing it ends all sessions. */
  envPassword: string;
  users: UserStore;
}

/**
 * Login with a stateless session cookie (`expiry.sessions.name.signature`). Sessions survive
 * manager restarts and end when the user's session counter is raised: on a new password or role,
 * on "sign out everywhere", and when the user is removed.
 */
export class Auth {
  private readonly key: Buffer;
  private readonly perClient = new RateLimit(CLIENT_LIMIT);
  private readonly overall = new RateLimit(GLOBAL_LIMIT);

  constructor(private readonly options: AuthOptions) {
    this.key = this.loadKey();
  }

  /**
   * The user with this name and password, null otherwise. Wrong attempts are limited per client
   * address, and for all clients together with a higher ceiling, so one client cannot lock the others out.
   */
  async authenticate(name: string, password: string, client: string): Promise<Principal | null> {
    this.perClient.take(client);
    try {
      this.overall.take();
    } catch (error) {
      this.perClient.refund(client);
      throw error;
    }
    const user = await this.options.users.authenticate(name, password);
    if (user) {
      this.perClient.refund(client);
      this.overall.refund();
    }
    return user;
  }

  /** Set-Cookie value of a new session of the user. */
  issue(user: Principal, secure: boolean): string {
    const value = `${Math.floor(Date.now() / 1000) + MAX_AGE_S}.${user.sessions}.${user.name}`;
    return this.cookie(`${value}.${this.sign(value)}`, MAX_AGE_S, secure);
  }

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
    const [expires, sessions, ...name] = parts;
    const expected = Buffer.from(this.sign(value));
    const given = Buffer.from(signature);
    if (given.length !== expected.length || !timingSafeEqual(given, expected) || Number(expires) * 1000 < Date.now()) return null;
    const user = this.options.users.find(name.join('.'));
    return user && String(user.sessions) === sessions ? user : null;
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
