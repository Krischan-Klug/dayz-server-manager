import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { HttpError } from './errors.js';
import { hashPassword, PASSWORD_COST, verifyPassword } from './passwords.js';
import { readSecretFile, sameSecret, writeSecretFile } from './secrets.js';
import { BUILT_IN_OWNER, MIN_PASSWORD_LENGTH, ROLES, USER_NAME, USER_NAME_RULE } from './shared/roles.js';
import type { NewUser, SessionUser, User, UserUpdate } from './shared/types.js';

/** A new random session id: part of every session cookie of a user, replaced to end them all. */
const newSession = () => randomBytes(16).toString('hex');

/** A user stored without a session id gets a new one, which signs it out. */
const sessionId = z.string().min(1).default(newSession);

const storedUser = z.object({
  /** Lowercase */
  name: z.string(),
  role: z.enum(ROLES),
  /** `scrypt$<N>$<r>$<p>$<salt hex>$<key hex>` */
  passwordHash: z.string(),
  createdAt: z.string().default(() => new Date().toISOString()),
  lastLogin: z.string().nullable().default(null),
  session: sessionId,
});
type StoredUser = z.infer<typeof storedUser>;

/** `users.json`. Of the built-in owner only its sign-ins are kept, never its password. */
const fileSchema = z.object({
  version: z.literal(1).default(1),
  users: z.array(storedUser).default([]),
  builtIn: z.object({ lastLogin: z.string().nullable().default(null), session: sessionId }).default(() => ({ lastLogin: null, session: newSession() })),
});
type StoredUsers = z.infer<typeof fileSchema>;

/** Names are compared ignoring case and kept in lowercase. */
const userName = z
  .string()
  .trim()
  .toLowerCase()
  .regex(USER_NAME, `Names are ${USER_NAME_RULE}`);
const newPassword = z.string().min(MIN_PASSWORD_LENGTH, `At least ${MIN_PASSWORD_LENGTH} characters`).max(1024);
const newUser = z.object({ name: userName, role: z.enum(ROLES), password: newPassword });

/** A user as a session sees it, with the session id its cookie must carry. */
export interface Principal extends SessionUser {
  session: string;
}

/**
 * The users of the manager, in `users.json` in the manager's secrets volume. With `UI_PASSWORD`
 * set there is also the built-in owner `owner`, whose password is that variable; it is never
 * stored and cannot be changed or removed here. There is always at least one owner, and changing
 * a user's password or role, or removing the user, ends that user's sessions: each user has a
 * random session id that every cookie carries, and a new id ends them all. A removed user's id goes
 * with it, so a new user of the same name never takes over its sessions.
 */
export class UserStore {
  private state: StoredUsers;
  /** Checked when a name is unknown, so the time a login takes does not tell which names exist */
  private dummyHash?: Promise<string>;

  constructor(
    private readonly file: string,
    private readonly envPassword = '',
    /** The scrypt cost of new hashes; only tests lower it */
    private readonly cost = PASSWORD_COST,
  ) {
    this.state = readSecretFile(file, fileSchema) ?? fileSchema.parse({});
  }

  /** UI_PASSWORD is set. */
  get hasBuiltIn(): boolean {
    return this.envPassword !== '';
  }

  /** The built-in owner first, then by name. */
  list(): User[] {
    const builtIn: User[] = this.hasBuiltIn
      ? [{ name: BUILT_IN_OWNER, role: 'owner', builtIn: true, createdAt: null, lastLogin: this.state.builtIn.lastLogin }]
      : [];
    const stored = [...this.state.users]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(({ name, role, createdAt, lastLogin }): User => ({ name, role, builtIn: false, createdAt, lastLogin }));
    return [...builtIn, ...stored];
  }

  find(name: string): Principal | undefined {
    if (this.isBuiltIn(name)) return { name: BUILT_IN_OWNER, role: 'owner', builtIn: true, session: this.state.builtIn.session };
    const user = this.stored(name);
    return user && { name: user.name, role: user.role, builtIn: false, session: user.session };
  }

  /** The user with this name and password, null otherwise. Records the login. */
  async authenticate(name: string, password: string): Promise<Principal | null> {
    const key = name.trim().toLowerCase();
    if (this.isBuiltIn(key)) {
      if (!sameSecret(password, this.envPassword)) return null;
      this.state.builtIn.lastLogin = new Date().toISOString();
    } else {
      const user = this.stored(key);
      const ok = await verifyPassword(password, user?.passwordHash ?? (await (this.dummyHash ??= hashPassword('not-a-user-password', this.cost))));
      // The user may have been removed while the password was checked.
      if (!ok || !user || this.stored(key) !== user) return null;
      user.lastLogin = new Date().toISOString();
    }
    this.save();
    return this.find(key)!;
  }

  /** Checks a new user and hashes the password; `add` stores it. */
  async prepare(input: NewUser): Promise<StoredUser> {
    const { name, role, password } = newUser.parse(input);
    if (name === BUILT_IN_OWNER) throw new HttpError(409, `The name "${BUILT_IN_OWNER}" is reserved for the owner set by UI_PASSWORD`);
    return { name, role, passwordHash: await hashPassword(password, this.cost), createdAt: new Date().toISOString(), lastLogin: null, session: newSession() };
  }

  /** Stores a user `prepare` made. */
  add(user: StoredUser): void {
    if (this.stored(user.name)) throw new HttpError(409, `There is already a user named ${user.name}`);
    this.state.users.push(user);
    this.save();
  }

  async create(input: NewUser): Promise<void> {
    this.add(await this.prepare(input));
  }

  /**
   * Changes the role or password of a user; `by` cannot change its own role. A new role or
   * password ends the user's sessions; a request that changes neither changes nothing.
   */
  async update(name: string, changes: UserUpdate, by: string): Promise<void> {
    const { role, password } = changes;
    const passwordHash = password === undefined ? undefined : await hashPassword(newPassword.parse(password), this.cost);
    const user = this.editable(name);
    const newRole = role !== undefined && role !== user.role;
    if (newRole) {
      if (user.name === by) throw new HttpError(409, 'You cannot change your own role');
      if (user.role === 'owner') this.keepAnOwner();
      user.role = role;
    }
    if (passwordHash !== undefined) user.passwordHash = passwordHash;
    if (!newRole && passwordHash === undefined) return;
    user.session = newSession();
    this.save();
  }

  /** Removes a user other than `by`. */
  remove(name: string, by: string): void {
    const user = this.editable(name);
    if (user.name === by) throw new HttpError(409, 'You cannot remove yourself');
    if (user.role === 'owner') this.keepAnOwner();
    this.state.users = this.state.users.filter((other) => other !== user);
    this.save();
  }

  /** Ends every session of the user, in every browser. */
  endSessions(name: string): void {
    if (this.isBuiltIn(name)) this.state.builtIn.session = newSession();
    else this.editable(name).session = newSession();
    this.save();
  }

  private isBuiltIn(name: string): boolean {
    return this.hasBuiltIn && name.toLowerCase() === BUILT_IN_OWNER;
  }

  private stored(name: string): StoredUser | undefined {
    const key = name.toLowerCase();
    return this.state.users.find((user) => user.name === key);
  }

  private editable(name: string): StoredUser {
    if (this.isBuiltIn(name)) throw new HttpError(409, 'This owner is set by UI_PASSWORD in the environment');
    const user = this.stored(name);
    if (!user) throw new HttpError(404, 'No such user');
    return user;
  }

  /** Throws when the owner about to lose the role or be removed is the last one. */
  private keepAnOwner(): void {
    const owners = this.state.users.filter((user) => user.role === 'owner').length + (this.hasBuiltIn ? 1 : 0);
    if (owners <= 1) throw new HttpError(409, 'There must always be an owner');
  }

  private save(): void {
    writeSecretFile(this.file, `${JSON.stringify(this.state, null, 2)}\n`);
  }
}
