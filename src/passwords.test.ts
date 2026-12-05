import { scryptSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from './passwords.js';

describe('passwords', () => {
  it('hashes with a random salt and verifies', async () => {
    const first = await hashPassword('ui-pass-123');
    const second = await hashPassword('ui-pass-123');
    // The parameters are part of the hash, so stronger ones later still verify the old hashes.
    expect(first).toMatch(/^scrypt\$32768\$8\$3\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    expect(first).not.toBe(second);
    expect(await verifyPassword('ui-pass-123', first)).toBe(true);
    expect(await verifyPassword('ui-pass-124', first)).toBe(false);
    expect(await verifyPassword('ui-pass-123', 'garbage')).toBe(false);
    // A hash that asks for more memory than allowed is refused unread.
    expect(await verifyPassword('ui-pass-123', first.replace('$32768$', '$1048576$'))).toBe(false);
  });

  it('verifies with the parameters stored in the hash', async () => {
    const salt = Buffer.alloc(16, 1);
    const key = scryptSync('ui-pass-123', salt, 32, { N: 1024, r: 8, p: 1 });
    expect(await verifyPassword('ui-pass-123', ['scrypt', 1024, 8, 1, salt.toString('hex'), key.toString('hex')].join('$'))).toBe(true);
    // A hash made at another cost names that cost.
    const cheap = await hashPassword('ui-pass-123', { N: 1024, r: 8, p: 1 });
    expect(cheap).toMatch(/^scrypt\$1024\$8\$1\$/);
    expect(await verifyPassword('ui-pass-123', cheap)).toBe(true);
  });
});
