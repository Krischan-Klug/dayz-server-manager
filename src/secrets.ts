import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { HttpError } from './errors.js';
import type { Accounts } from './shared/types.js';

/** The accounts the manager keeps in `secrets.json`. */
const storedSchema = z.object({
  steamUsername: z.string(),
  steamPassword: z.string(),
  /** Steam Web API key for Workshop search and required items, optional */
  steamApiKey: z.string(),
  /** In-game admin password (#login), empty turns it off */
  adminPassword: z.string(),
  /** The UI password as `scrypt$<salt hex>$<key hex>`, never in plain text */
  uiPasswordHash: z.string(),
});

export type StoredSecrets = z.infer<typeof storedSchema>;
export type AccountValues = Omit<StoredSecrets, 'uiPasswordHash'>;

const EMPTY: StoredSecrets = { steamUsername: '', steamPassword: '', steamApiKey: '', adminPassword: '', uiPasswordHash: '' };
const KEY_LENGTH = 32;

/** Writes a file only its owner can read, atomically: readers see the old or the new content, never a part. */
export function writeSecretFile(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temp, content, { mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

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

const sha256 = (value: string) => createHash('sha256').update(value).digest();

/**
 * The accounts of this instance in one file in the manager's secrets volume. The instance counts as set up once
 * the file exists. Everything that uses a value reads it here when it needs it, so changes apply
 * without a restart. `UI_PASSWORD`, when set, is the UI password instead of the stored one.
 */
export class SecretStore {
  private current: StoredSecrets | null;

  constructor(
    private readonly file: string,
    private readonly envPassword = '',
  ) {
    this.current = fs.existsSync(file) ? storedSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8'))) : null;
  }

  get isSetUp(): boolean {
    return this.current !== null;
  }

  get passwordFromEnv(): boolean {
    return this.envPassword !== '';
  }

  /** The current values, all empty before the setup. */
  get values(): Readonly<AccountValues> {
    return this.current ?? EMPTY;
  }

  /** What the UI may see: secrets only as set or not set. */
  summary(): Accounts {
    const { steamUsername, steamPassword, steamApiKey, adminPassword } = this.values;
    return {
      steamUsername,
      steamPassword: steamPassword !== '',
      steamApiKey: steamApiKey !== '',
      adminPassword: adminPassword !== '',
      uiPasswordFromEnv: this.passwordFromEnv,
    };
  }

  /** Values that must never appear in the log. */
  redactable(): string[] {
    const { steamUsername, steamPassword, steamApiKey, adminPassword } = this.values;
    return [steamUsername, steamPassword, steamApiKey, adminPassword, this.envPassword];
  }

  async checkUiPassword(candidate: string): Promise<boolean> {
    if (this.passwordFromEnv) return timingSafeEqual(sha256(candidate), sha256(this.envPassword));
    return this.current?.uiPasswordHash ? verifyPassword(candidate, this.current.uiPasswordHash) : false;
  }

  /**
   * Creates the file, once. The UI password is `UI_PASSWORD` when that is set: its hash is kept
   * too, so removing it from the environment later does not lock the UI.
   */
  async setUp(values: AccountValues, uiPassword?: string): Promise<void> {
    const password = this.passwordFromEnv ? this.envPassword : uiPassword;
    if (!password) throw new HttpError(400, 'Choose a manager password');
    const uiPasswordHash = await hashPassword(password);
    // Checked after the hashing, so two concurrent setups cannot both pass.
    if (this.current) throw new HttpError(409, 'The manager is already set up');
    this.save({ ...values, uiPasswordHash });
  }

  async update(changes: Partial<AccountValues>, uiPassword?: string): Promise<void> {
    if (!this.current) throw new HttpError(409, 'Finish the setup first');
    if (uiPassword !== undefined && this.passwordFromEnv) throw new HttpError(409, 'The password is set by UI_PASSWORD in the environment');
    const hash = uiPassword === undefined ? {} : { uiPasswordHash: await hashPassword(uiPassword) };
    const given = Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined));
    this.save({ ...this.current, ...given, ...hash });
  }

  private save(next: StoredSecrets): void {
    writeSecretFile(this.file, `${JSON.stringify(next, null, 2)}\n`);
    this.current = next;
  }
}
