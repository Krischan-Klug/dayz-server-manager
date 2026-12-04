import { z } from 'zod';
import { HttpError } from './errors.js';
import { readSecretFile, writeSecretFile } from './secrets.js';
import type { Accounts } from './shared/types.js';

/** The accounts as `secrets.json` keeps them. Missing fields are empty, as on a new instance. */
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

const EMPTY: AccountValues = { steamUsername: '', steamPassword: '', steamApiKey: '', adminPassword: '' };

/**
 * The accounts of this instance: the Steam account, the Steam Web API key and the in-game admin
 * password, in `secrets.json` in the secrets volume. The instance counts as set up once the file
 * exists. Everything that uses a value reads it here when it needs it, so changes apply without a
 * restart.
 */
export class AccountStore {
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

  /** What the UI may see: the Steam account name, and every secret only as set or not set. */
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
