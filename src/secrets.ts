import { createHash, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import fs from 'node:fs';
import { z } from 'zod';
import { writeAtomic } from './atomic.js';
import { HttpError } from './errors.js';
import type { Accounts } from './shared/types.js';
import { messageOf } from './shared/format.js';

/** The accounts the manager keeps in `secrets.json`. Missing fields are empty, as on a new instance. */
const storedSchema = z.object({
  version: z.literal(1).default(1),
  steamUsername: z.string().default(''),
  steamPassword: z.string().default(''),
  /** Steam Web API key for Workshop search and required items, optional */
  steamApiKey: z.string().default(''),
  /** In-game admin password (#login), empty turns it off */
  adminPassword: z.string().default(''),
});

type AccountValues = Omit<z.infer<typeof storedSchema>, 'version'>;

const withoutVersion = ({ version: _, ...values }: z.infer<typeof storedSchema>): AccountValues => values;

const EMPTY: AccountValues ={ steamUsername: '', steamPassword: '', steamApiKey: '', adminPassword: '' };

/**
 * scrypt with 32 MiB of memory per hash (N = 2^15, r = 8, p = 3), one of OWASP's recommended
 * settings. Kept small in memory on purpose: hashes run in parallel on Node's thread pool, beside
 * the game on the same machine. `maxmem` must exceed 128 · N · r.
 */
const SCRYPT = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 ** 2 } as const;
const KEY_LENGTH = 32;
/** The largest cost a stored hash may ask for, so a planted hash cannot exhaust the memory */
const MAX_COST = 2 ** 17;

/** Writes a file only its owner can read, atomically: readers see the old or the new content, never a part. */
export const writeSecretFile = (file: string, content: string) => writeAtomic(file, content, 0o600);

/**
 * Reads one of the manager's own JSON files, null when it does not exist. A file that cannot be
 * read stops the manager instead of being replaced with empty data, which would lose accounts,
 * users or hooks for good.
 */
export function readSecretFile<T>(file: string, schema: z.ZodType<T>): T | null {
  if (!fs.existsSync(file)) return null;
  try {
    return schema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (error) {
    throw new Error(
      `${file} cannot be read: ${error instanceof z.ZodError ? z.prettifyError(error) : messageOf(error)}. ` +
        'Repair it or put back a copy; the manager does not start without it, so that nothing in it is lost.',
    );
  }
}

const derive = (password: string, salt: Buffer, length: number, options: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) => scrypt(password, salt, length, options, (error, key) => (error ? reject(error) : resolve(key))));

/** A salted scrypt hash with its parameters: `scrypt$<N>$<r>$<p>$<salt hex>$<key hex>`. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, KEY_LENGTH, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('hex'), key.toString('hex')].join('$');
}

/** Whether `candidate` matches the hash, with the parameters the hash was made with. */
export async function verifyPassword(candidate: string, hash: string): Promise<boolean> {
  const [scheme, ...fields] = hash.split('$');
  const [N, r, p] = fields.slice(0, 3).map(Number) as [number, number, number];
  const [salt, key] = fields.slice(3);
  if (scheme !== 'scrypt' || fields.length !== 5 || !salt || !key || ![N, r, p].every(Number.isInteger) || N > MAX_COST || r > 16 || p > 16) {
    return false;
  }
  const expected = Buffer.from(key, 'hex');
  const derived = await derive(candidate, Buffer.from(salt, 'hex'), expected.length, { N, r, p, maxmem: 256 * N * r });
  return timingSafeEqual(derived, expected);
}

/**
 * The accounts of this instance in one file in the manager's secrets volume. The instance counts as set up once
 * the file exists. Everything that uses a value reads it here when it needs it, so changes apply
 * without a restart.
 */
export class SecretStore {
  private current: AccountValues | null;

  constructor(private readonly file: string) {
    const stored = readSecretFile(file, storedSchema);
    this.current = stored && withoutVersion(stored);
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
    writeSecretFile(this.file, `${JSON.stringify({ version: 1, ...next }, null, 2)}\n`);
    this.current = next;
  }
}

/** Whether two secrets are the same, compared in a time that does not tell how much of one matches. */
export const sameSecret = (a: string, b: string): boolean => {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
};
