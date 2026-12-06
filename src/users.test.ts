import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHEAP_PASSWORDS, tempFile } from './testing.js';
import { UserStore } from './users.js';

/** A store with an owner `boss`. */
async function withOwner(envPassword = '') {
  const file = tempFile('users.json');
  const users = new UserStore(file, envPassword, CHEAP_PASSWORDS);
  await users.create({ name: 'boss', role: 'owner', password: 'owner-pass-1' });
  return { file, users };
}

describe('UserStore', () => {
  it('keeps names in lowercase and passwords only as hashes, readable by the manager only', async () => {
    const { file, users } = await withOwner();
    await users.create({ name: ' Mia.Admin ', role: 'admin', password: 'mia-pass-123' });
    const stored = fs.readFileSync(file, 'utf8');
    expect(stored).not.toContain('mia-pass-123');
    expect(stored).toContain('"name": "mia.admin"');
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    // A new manager reads the same file.
    expect(new UserStore(file).list().map((user) => user.name)).toEqual(['boss', 'mia.admin']);
  });

  it('checks names and passwords', async () => {
    const { users } = await withOwner();
    const add = (name: string, password = 'some-pass-123') => users.create({ name, role: 'admin', password });
    await expect(add('ab')).rejects.toThrow('Names are 3 to 32 characters');
    await expect(add('x'.repeat(33))).rejects.toThrow('Names are 3 to 32 characters');
    await expect(add('two words')).rejects.toThrow('Names are 3 to 32 characters');
    await expect(add('mia', 'short-pass')).resolves.toBeUndefined();
    await expect(add('max', 'too-short')).rejects.toThrow('At least 10 characters');
    await expect(add('MIA')).rejects.toMatchObject({ status: 409 });
    await expect(add('owner')).rejects.toMatchObject({ status: 409 });
  });

  it('signs in by name ignoring its case, and records the login', async () => {
    const { users } = await withOwner();
    expect(await users.authenticate('boss', 'wrong-pass-1')).toBeNull();
    expect(await users.authenticate('nobody', 'owner-pass-1')).toBeNull();
    expect(users.list()[0]?.lastLogin).toBeNull();
    expect(await users.authenticate('BOSS', 'owner-pass-1')).toEqual({ name: 'boss', role: 'owner', builtIn: false, session: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(users.list()[0]?.lastLogin).toEqual(expect.any(String));
  });

  it('has a built-in owner with UI_PASSWORD that is never stored or changed', async () => {
    const { file, users } = await withOwner('env-pass-123');
    expect(await users.authenticate('Owner', 'env-pass-123')).toMatchObject({ name: 'owner', role: 'owner', builtIn: true });
    expect(await users.authenticate('owner', 'owner-pass-1')).toBeNull();
    expect(users.list().map(({ name, builtIn }) => [name, builtIn])).toEqual([
      ['owner', true],
      ['boss', false],
    ]);
    expect(fs.readFileSync(file, 'utf8')).not.toContain('env-pass-123');
    await expect(users.update('owner', { password: 'new-pass-123' }, 'boss')).rejects.toMatchObject({ status: 409 });
    expect(() => users.remove('owner', 'boss')).toThrow(expect.objectContaining({ status: 409 }));
    // Without the variable there is no such owner.
    expect(await new UserStore(file).authenticate('owner', 'env-pass-123')).toBeNull();
  });

  it('always keeps an owner', async () => {
    const { users } = await withOwner();
    await expect(users.update('boss', { role: 'admin' }, 'someone')).rejects.toThrow('There must always be an owner');
    expect(() => users.remove('boss', 'someone')).toThrow('There must always be an owner');

    await users.create({ name: 'second', role: 'owner', password: 'second-pass-1' });
    await users.update('boss', { role: 'admin' }, 'second');
    expect(users.find('boss')?.role).toBe('admin');

    // The built-in owner counts.
    const builtIn = await withOwner('env-pass-123');
    builtIn.users.remove('boss', 'owner');
    expect(builtIn.users.list().map((user) => user.name)).toEqual(['owner']);
  });

  it('never lets a user demote or remove itself', async () => {
    const { users } = await withOwner();
    await users.create({ name: 'second', role: 'owner', password: 'second-pass-1' });
    await expect(users.update('boss', { role: 'admin' }, 'boss')).rejects.toThrow('You cannot change your own role');
    expect(() => users.remove('boss', 'boss')).toThrow('You cannot remove yourself');
    // Its own password it may change.
    await users.update('boss', { password: 'owner-pass-2' }, 'boss');
    expect(await users.authenticate('boss', 'owner-pass-2')).not.toBeNull();
  });

  it('ends the sessions of a user whose password or role changes, and never hands them to a new user of the same name', async () => {
    const { users } = await withOwner();
    await users.create({ name: 'mia', role: 'moderator', password: 'mia-pass-123' });
    const seen = [users.find('mia')!.session];
    const changed = () => {
      const session = users.find('mia')!.session;
      expect(seen).not.toContain(session);
      seen.push(session);
    };
    // A request that changes nothing keeps the sessions.
    await users.update('mia', {}, 'boss');
    await users.update('mia', { role: 'moderator' }, 'boss');
    expect(users.find('mia')!.session).toBe(seen[0]);
    await users.update('mia', { role: 'admin' }, 'boss');
    expect(users.find('mia')?.role).toBe('admin');
    changed();
    await users.update('mia', { password: 'mia-pass-456' }, 'boss');
    changed();
    users.endSessions('mia');
    changed();
    users.remove('mia', 'boss');
    expect(users.find('mia')).toBeUndefined();
    await users.create({ name: 'mia', role: 'owner', password: 'mia-pass-789' });
    changed();
  });

  it('reads a file with missing fields, and refuses to start on one it cannot read', async () => {
    const file = tempFile('users.json');
    fs.writeFileSync(file, JSON.stringify({ users: [{ name: 'boss', role: 'owner', passwordHash: 'x' }] }));
    const users = new UserStore(file);
    expect(users.list()).toEqual([{ name: 'boss', role: 'owner', builtIn: false, createdAt: expect.any(String), lastLogin: null }]);
    expect(users.find('boss')?.session).toMatch(/^[0-9a-f]{32}$/);

    fs.writeFileSync(file, '{"users": [');
    expect(() => new UserStore(file)).toThrow(`${file} cannot be read`);
    // Nothing is overwritten.
    expect(fs.readFileSync(file, 'utf8')).toBe('{"users": [');
  });
});
