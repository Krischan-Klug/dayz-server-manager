import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { HttpError } from '../errors.js';
import { writeSecretFile } from '../secrets.js';

const COOKIE = 'dzm_session';
const MAX_AGE_S = 30 * 24 * 3600;
const WINDOW_MS = 5 * 60_000;

/** At most `limit` counted attempts within five minutes. */
export class RateLimit {
  private times: number[] = [];

  constructor(private readonly limit: number) {}

  /** Throws once the limit is reached. */
  check(): void {
    const now = Date.now();
    this.times = this.times.filter((time) => now - time < WINDOW_MS);
    if (this.times.length >= this.limit) throw new HttpError(429, 'Too many attempts, try again in a few minutes');
  }

  count(): void {
    this.times.push(Date.now());
  }
}

export interface AuthOptions {
  /** Random signing secret in the data volume, created on first use */
  keyFile: string;
  checkPassword: (candidate: string) => Promise<boolean>;
  /** UI_PASSWORD, empty when unset. Mixed into the signing key, so changing it ends all sessions. */
  envPassword: string;
}

/**
 * Single-password login with a stateless session cookie (`expiry.signature`). Sessions survive
 * manager restarts and end when the password changes: the UI rotates the signing secret then.
 */
export class Auth {
  private key: Buffer;
  private readonly failures = new RateLimit(10);

  constructor(private readonly options: AuthOptions) {
    this.key = this.loadKey();
  }

  /** Checks the UI password; wrong attempts are limited. */
  async check(candidate: string): Promise<boolean> {
    this.failures.check();
    const ok = await this.options.checkPassword(candidate);
    if (!ok) this.failures.count();
    return ok;
  }

  /** Returns the Set-Cookie value, or null for a wrong password. */
  async login(candidate: string, secure: boolean): Promise<string | null> {
    return (await this.check(candidate)) ? this.issue(secure) : null;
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
