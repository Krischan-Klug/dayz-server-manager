import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';

/**
 * scrypt with 32 MiB of memory per hash (N = 2^15, r = 8, p = 3), one of OWASP's recommended
 * settings. Kept small in memory on purpose: hashes run in parallel on Node's thread pool, beside
 * the game on the same machine. `maxmem` must exceed 128 · N · r.
 */
const SCRYPT = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 ** 2 } as const;
const KEY_LENGTH = 32;
/** The largest cost a stored hash may ask for, so a planted hash cannot exhaust the memory */
const MAX_COST = 2 ** 17;

const derive = (password: string, salt: Buffer, length: number, options: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) => scrypt(password, salt, length, options, (error, key) => (error ? reject(error) : resolve(key))));

/** A salted scrypt hash of a user's password with its parameters: `scrypt$<N>$<r>$<p>$<salt hex>$<key hex>`. */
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
