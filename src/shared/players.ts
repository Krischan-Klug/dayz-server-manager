// The ways a player is identified, for the backend and the UI's input checks alike.

/** A Steam account: 17 digits, starting with 7656 */
export const STEAM64 = /^7656\d{13}$/;

/** BattlEye's GUID of a Steam account: 32 hex digits */
export const BE_GUID = /^[0-9a-f]{32}$/;

/** The game's player ID in the admin log, ban.txt and whitelist.txt: URL-safe base64 of a SHA-256 */
export const PLAYER_ID = /^[A-Za-z0-9_-]{43}=$/;

/** An IPv4 address, as BattlEye bans one */
export const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/** One of these patterns without its anchors, to build a longer pattern around it. */
export const inner = (pattern: RegExp) => pattern.source.slice(1, -1);
