import { describe, expect, it } from 'vitest';
import { manager, setUp } from './testing.js';

describe('users', () => {
  it('are managed by owners, and every change ends the sessions of the user it changes', async () => {
    const { call, cookie, login } = await setUp();
    const added = await call('POST', '/api/users', { name: 'Mia', role: 'moderator', password: 'mia-pass-123' }, cookie);
    expect(added.body).toEqual({ name: 'mia', role: 'moderator', builtIn: false, createdAt: expect.any(String), lastLogin: null });
    expect((await call('GET', '/api/users', undefined, cookie)).body).toEqual([
      { name: 'boss', role: 'owner', builtIn: false, createdAt: expect.any(String), lastLogin: null },
      added.body,
    ]);
    expect(JSON.stringify(added.body)).not.toContain('scrypt');
    expect((await call('POST', '/api/users', { name: 'MIA', role: 'admin', password: 'mia-pass-123' }, cookie)).status).toBe(409);
    expect((await call('POST', '/api/users', { name: 'ab', role: 'admin', password: 'ab-pass-1234' }, cookie)).status).toBe(400);
    expect((await call('POST', '/api/users', { name: 'max', role: 'god', password: 'max-pass-123' }, cookie)).status).toBe(400);

    let mia = await login('mia', 'mia-pass-123');
    expect((await call('PATCH', '/api/users/MIA', { role: 'admin' }, cookie)).body).toMatchObject({ name: 'mia', role: 'admin' });
    expect((await call('GET', '/api/metrics', undefined, mia)).status).toBe(401);

    mia = await login('mia', 'mia-pass-123');
    expect((await call('PATCH', '/api/users/mia', { password: 'mia-pass-456' }, cookie)).status).toBe(200);
    expect((await call('GET', '/api/metrics', undefined, mia)).status).toBe(401);
    expect(await login('mia', 'mia-pass-123')).toBeUndefined();

    mia = await login('mia', 'mia-pass-456');
    expect((await call('DELETE', '/api/users/mia', undefined, cookie)).body).toEqual({ ok: true });
    expect((await call('GET', '/api/users', undefined, cookie)).body).toHaveLength(1);
    expect((await call('GET', '/api/metrics', undefined, mia)).status).toBe(401);
    expect((await call('DELETE', '/api/users/mia', undefined, cookie)).status).toBe(404);
  });

  it('never lets an owner demote or remove itself', async () => {
    const { call, cookie } = await setUp();
    expect(await call('PATCH', '/api/users/boss', { role: 'admin' }, cookie)).toMatchObject({ status: 409, body: { error: 'You cannot change your own role' } });
    expect(await call('DELETE', '/api/users/boss', undefined, cookie)).toMatchObject({ status: 409, body: { error: 'You cannot remove yourself' } });
  });

  it('shows the built-in owner but never changes it', async () => {
    const { call, login, users } = manager('env-pass-123');
    const cookie = await login('owner', 'env-pass-123');
    await users.create({ name: 'boss', role: 'owner', password: 'owner-pass-1' });
    expect((await call('GET', '/api/users', undefined, cookie)).body).toMatchObject([
      { name: 'owner', builtIn: true },
      { name: 'boss', builtIn: false },
    ]);
    const boss = await login('boss', 'owner-pass-1');
    expect((await call('PATCH', '/api/users/owner', { role: 'admin' }, boss)).status).toBe(409);
    expect((await call('PATCH', '/api/users/owner', { password: 'new-pass-123' }, boss)).status).toBe(409);
    expect((await call('DELETE', '/api/users/owner', undefined, boss)).status).toBe(409);
    expect((await call('POST', '/api/users', { name: 'owner', role: 'admin', password: 'some-pass-123' }, boss)).status).toBe(409);
    // With the built-in owner, the last stored owner can go.
    expect((await call('DELETE', '/api/users/boss', undefined, cookie)).status).toBe(200);
  });

  it('ends no session and records nothing for a change that changes nothing', async () => {
    const { call, cookie, events, signedIn } = await setUp();
    const mia = await signedIn('mia', 'moderator');
    for (const update of [{}, { role: 'moderator' }]) {
      expect((await call('PATCH', '/api/users/mia', update, cookie)).body).toMatchObject({ name: 'mia', role: 'moderator' });
    }
    expect((await call('GET', '/api/session', undefined, mia)).body).toMatchObject({ user: { name: 'mia' } });
    expect(events).toEqual([]);

    expect((await call('PATCH', '/api/users/mia', { role: 'admin' }, cookie)).status).toBe(200);
    expect((await call('GET', '/api/session', undefined, mia)).body).toMatchObject({ user: null });
    expect(events).toEqual(['changed: User mia: role set to admin (by boss)']);
  });

  it('changes the own password only with the current one, which keeps this browser signed in', async () => {
    const { call, cookie, events, login } = await setUp();
    expect(await call('PATCH', '/api/users/Boss', { password: 'new-pass-123' }, cookie)).toMatchObject({
      status: 409,
      body: { error: 'Change your own password with your current one (PUT /api/session/password)' },
    });
    expect((await call('GET', '/api/session', undefined, cookie)).body).toMatchObject({ user: { name: 'boss' } });
    expect(await login('boss', 'new-pass-123')).toBeUndefined();
    expect(events).toEqual([]);
  });
});
