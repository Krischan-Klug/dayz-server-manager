import { createHash } from 'node:crypto';

/** BattlEye's GUID of a Steam account: MD5 of "BE" and the Steam64 ID as 8 bytes, little-endian. */
export function battlEyeGuid(steam64: string): string {
  const id = Buffer.alloc(8);
  id.writeBigUInt64LE(BigInt(steam64));
  return createHash('md5').update(Buffer.concat([Buffer.from('BE'), id])).digest('hex');
}

/** The game's player ID of a Steam account: SHA-256 of the Steam64 ID as text, in URL-safe base64. */
export const playerId = (steam64: string) =>
  createHash('sha256').update(steam64).digest('base64').replaceAll('+', '-').replaceAll('/', '_');
