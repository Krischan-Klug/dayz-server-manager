import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { HttpError } from '../errors.js';
import { writeSecretFile } from '../secrets.js';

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
  checkPassword: (candidate: string) => Promise<boolean>;
  /** UI_PASSWORD, empty when unset. Mixed into the signing key, so changing it ends all sessions. */
  envPassword: string;
}

/**
 * Single-password login with a stateless session cookie (`expiry.signature`). Sessions survive
 * manager restarts and end when the password changes or on "sign out everywhere": the signing
 * secret is replaced then.
 */
export class Auth {
  private key: Buffer;
  private readonly perClient = new RateLimit(CLIENT_LIMIT);
  private readonly overall = new RateLimit(GLOBAL_LIMIT);

  constructor(private readonly options: AuthOptions) {
    this.key = this.loadKey();
  }

  /**
   * Checks the UI password. Wrong attempts are limited per client address, and for all clients
   * together with a higher ceiling, so one client cannot lock the others out.
   */
  async check(candidate: string, client: string): Promise<boolean> {
    this.perClient.take(client);
    try {
      this.overall.take();
    } catch (error) {
      this.perClient.refund(client);
      throw error;
    }
    const ok = await this.options.checkPassword(candidate);
    if (ok) {
      this.perClient.refund(client);
      this.overall.refund();
    }
    return ok;
  }

  /** Returns the Set-Cookie value, or null for a wrong password. */
  async login(candidate: string, client: string, secure: boolean): Promise<string | null> {
    return (await this.check(candidate, client)) ? this.issue(secure) : null;
  }

  /** Set-Cookie value of a new session. */
  issue(secure: boolean): string {
    const expires = String(Math.floor(Date.now() / 1000) + MAX_AGE_S);
    return this.cookie(`${expires}.${this.sign(expires)}`, MAX_AGE_S, secure);
  }

  logout(secure: boolean): string {
    return this.cookie('', 0, secure);
  }

  /** Ends every session. */
  rotate(): void {
    writeSecretFile(this.options.keyFile, randomBytes(32).toString('hex'));
    this.key = this.loadKey();
  }

  verify(cookieHeader: string | undefined): boolean {
    const token = cookieHeader
      ?.split(';')
      .map((part) => part.trim().split('='))
      .find(([name]) => name === COOKIE)?.[1];
    const [expires, signature] = token?.split('.') ?? [];
    if (!expires || !signature || Number(expires) * 1000 < Date.now()) return false;
    const expected = Buffer.from(this.sign(expires));
    const given = Buffer.from(signature);
    return given.length === expected.length && timingSafeEqual(given, expected);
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
