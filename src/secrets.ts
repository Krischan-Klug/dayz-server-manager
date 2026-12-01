import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { z } from 'zod';
import { writeAtomic } from './atomic.js';
import { HttpError } from './errors.js';
import type { Accounts } from './shared/types.js';

/** The accounts the manager keeps in `secrets.json`. Keys it does not know are dropped when it is read. */
const storedSchema = z.object({
  steamUsername: z.string(),
  steamPassword: z.string(),
  /** Steam Web API key for Workshop search and required items, optional */
  steamApiKey: z.string(),
  /** In-game admin password (#login), empty turns it off */
  adminPassword: z.string(),
});

export type AccountValues = z.infer<typeof storedSchema>;

const EMPTY: AccountValues = { steamUsername: '', steamPassword: '', steamApiKey: '', adminPassword: '' };
const KEY_LENGTH = 32;

/** Writes a file only its owner can read, atomically: readers see the old or the new content, never a part. */
export const writeSecretFile = (file: string, content: string) => writeAtomic(file, content, 0o600);

const derive = (password: string, salt: Buffer, length: number) =>
  new Promise<Buffer>((resolve, reject) => scrypt(password, salt, length, (error, key) => (error ? reject(error) : resolve(key))));

/** A salted scrypt hash: `scrypt$<salt hex>$<key hex>`. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${(await derive(password, salt, KEY_LENGTH)).toString('hex')}`;
}

export async function verifyPassword(candidate: string, hash: string): Promise<boolean> {
  const [scheme, salt, key] = hash.split('$');
  if (scheme !== 'scrypt' || !salt || !key) return false;
  const expected = Buffer.from(key, 'hex');
  return timingSafeEqual(await derive(candidate, Buffer.from(salt, 'hex'), expected.length), expected);
}

/**
 * The accounts of this instance in one file in the manager's secrets volume. The instance counts as set up once
 * the file exists. Everything that uses a value reads it here when it needs it, so changes apply
 * without a restart.
 */
export class SecretStore {
  private current: AccountValues | null;

  constructor(private readonly file: string) {
    this.current = fs.existsSync(file) ? storedSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8'))) : null;
  }

  get isSetUp(): boolean {
    return this.current !== null;
  }

  /** The current values, all empty before the setup. */
  get values(): Readonly<AccountValues> {
    return this.current ?? EMPTY;
  }

  /** What the UI may see: secrets only as set or not set. */
  summary(): Accounts {
    const { steamUsername, steamPassword, steamApiKey, adminPassword } = this.values;
    return { steamUsername, steamPassword: steamPassword !== '', steamApiKey: steamApiKey !== '', adminPassword: adminPassword !== '' };
  }

  /** Values that must never appear in the log. */
  redactable(): string[] {
    const { steamUsername, steamPassword, steamApiKey, adminPassword } = this.values;
    return [steamUsername, steamPassword, steamApiKey, adminPassword];
  }

  /** Creates the file, once. */
  setUp(values: AccountValues): void {
    if (this.current) throw new HttpError(409, 'The manager is already set up');
    this.save(values);
  }

  update(changes: Partial<AccountValues>): void {
    if (!this.current) throw new HttpError(409, 'Finish the setup first');
    const given = Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined));
    this.save({ ...this.current, ...given });
  }

  private save(next: AccountValues): void {
    writeSecretFile(this.file, `${JSON.stringify(next, null, 2)}\n`);
    this.current = next;
  }
}
