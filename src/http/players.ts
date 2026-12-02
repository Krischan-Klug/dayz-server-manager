import { isDeepStrictEqual } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ConfigStore } from '../config/store.js';
import { HttpError } from '../errors.js';
import type { RecordEvent } from '../events.js';
import type { AccessLists } from '../players/access.js';
import type { Announcer } from '../players/announcer.js';
import { guidOf, type Bans } from '../players/bans.js';
import type { KnownPlayers } from '../players/known.js';
import { parsePlayers } from '../server/rcon.js';
import { MAX_MESSAGE } from '../shared/messages.js';
import type { Ban, BanRequest, KickRequest, KnownPlayer, TellRequest, Whitelist, WhitelistInput } from '../shared/types.js';
import { allow } from './access.js';
import { counted } from './changes.js';

export interface PlayerOptions {
  /** Runs an RCon command; 409 while RCon is not connected */
  command: (command: string) => Promise<string>;
  announcer: Announcer;
  known: KnownPlayers;
  bans: Bans;
  access: AccessLists;
  /** For the `enableWhitelist` entry of serverDZ.cfg */
  store: ConfigStore;
  /** Notes a change that only the next start applies */
  restartNeeded: () => void;
  record: RecordEvent;
}

const slotParams = z.object({ slot: z.coerce.number().int().min(0) });
const guid = z.string().min(1);
const message = z.string().trim().min(1).max(MAX_MESSAGE);
const reason = z.string().trim().max(MAX_MESSAGE).default('');
/** Bans last at most ten years; 0 is permanent */
const minutes = z.number().int().min(0).max(10 * 365 * 24 * 60);
const KNOWN_LIMIT = 100;
const idOf = (entry: { id: string }) => entry.id;

/** "1 hour", "7 days", "90 minutes": the duration of a ban for the history. */
function duration(minutes: number): string {
  const [count, unit] = minutes % 1440 === 0 ? [minutes / 1440, 'day'] : minutes % 60 === 0 ? [minutes / 60, 'hour'] : [minutes, 'minute'];
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}

/** The players, the ban list, the whitelist and the priority queue: `/api/players/...`. */
export function playerRoutes(app: FastifyInstance, options: PlayerOptions): void {
  const { command, announcer, known, bans, access, store, record } = options;
  const players = allow('players');
  const nameOf = (id: string) => known.get(id)?.name ?? null;
  const whitelist = (): Whitelist => ({ enabled: Number(store.load().content.settings.enableWhitelist ?? 0) === 1, entries: access.whitelist() });

  /** Slots are reused as players come and go: the slot is checked against a fresh player list first. */
  async function playerIn(slot: number, expected: string) {
    const player = parsePlayers(await command('players')).find((candidate) => candidate.slot === slot);
    if (player?.guid !== expected) throw new HttpError(409, 'The player is no longer online in that slot');
    return player;
  }

  app.get('/api/players/known', players, async (request): Promise<KnownPlayer[]> => {
    const { q } = z.object({ q: z.string().max(100).default('') }).parse(request.query);
    return known.search(q, KNOWN_LIMIT);
  });

  app.post('/api/players/message', players, async (request) => {
    const body = z.object({ message }).parse(request.body);
    await announcer.broadcast(body.message);
    return { ok: true };
  });

  app.post('/api/players/:slot/message', players, async (request) => {
    const { slot } = slotParams.parse(request.params);
    const body: TellRequest = z.object({ guid, message }).parse(request.body);
    await playerIn(slot, body.guid);
    await announcer.tell(slot, body.message);
    return { ok: true };
  });

  app.post('/api/players/:slot/kick', players, async (request) => {
    const { slot } = slotParams.parse(request.params);
    const body: KickRequest = z.object({ guid, reason }).parse(request.body);
    const player = await playerIn(slot, body.guid);
    await command(`kick ${slot} ${body.reason}`.trim());
    record('kicked', `Kicked ${player.name}${body.reason ? `: ${body.reason}` : ''}`, {
      name: player.name,
      guid: player.guid,
      ...(body.reason && { reason: body.reason }),
    });
    return { ok: true };
  });

  app.get('/api/players/bans', players, async (): Promise<Ban[]> => (await bans.list()).map((ban) => ({ ...ban, name: nameOf(ban.id) })));

  /** By GUID or Steam64 ID; a player online is kicked at once. */
  app.post('/api/players/bans', players, async (request) => {
    const body: BanRequest = z.object({ player: z.string(), minutes, reason }).parse(request.body);
    const id = guidOf(body.player);
    await bans.add(id, body.minutes, body.reason);
    const how = body.minutes === 0 ? 'permanently' : `for ${duration(body.minutes)}`;
    const name = nameOf(id);
    record('banned', `Banned ${name ?? id} ${how}${body.reason ? `: ${body.reason}` : ''}`, {
      ...(name && { name }),
      guid: id,
      minutes: body.minutes,
      ...(body.reason && { reason: body.reason }),
    });
    return { ok: true };
  });

  /** `id` is the GUID or IP address the entry must still hold. */
  app.delete('/api/players/bans/:index', players, async (request) => {
    const { index } = z.object({ index: z.coerce.number().int().min(0) }).parse(request.params);
    const { id } = z.object({ id: z.string().min(1) }).parse(request.query);
    const removed = await bans.remove(index, id);
    const name = nameOf(removed.id);
    // An IP address never goes into the structured fields.
    record('unbanned', `Unbanned ${name ?? removed.id}`, removed.kind === 'guid' ? { ...(name && { name }), guid: removed.id } : {});
    return { ok: true };
  });

  app.get('/api/players/whitelist', players, async (): Promise<Whitelist> => whitelist());

  app.put('/api/players/whitelist', players, async (request): Promise<Whitelist> => {
    const entries: WhitelistInput[] = z.array(z.object({ id: z.string(), note: z.string().max(MAX_MESSAGE) })).max(10_000).parse(request.body);
    const before = access.whitelist();
    const after = access.setWhitelist(entries);
    if (!isDeepStrictEqual(before, after)) record('changed', `Whitelist changed${counted(before.map(idOf), after.map(idOf))}`);
    return whitelist();
  });

  /** Whether only the players on the whitelist can join; the next start applies it. */
  app.put('/api/players/whitelist/enabled', players, async (request): Promise<Whitelist> => {
    const { enabled } = z.object({ enabled: z.boolean() }).parse(request.body);
    if (enabled !== whitelist().enabled) {
      const { content } = store.load();
      store.saveContent({ ...content, settings: { ...content.settings, enableWhitelist: enabled ? 1 : 0 } });
      options.restartNeeded();
      record('changed', `Whitelist switched ${enabled ? 'on' : 'off'}`);
    }
    return whitelist();
  });

  app.get('/api/players/priority', players, async (): Promise<string[]> => access.priority());

  app.put('/api/players/priority', players, async (request): Promise<string[]> => {
    const before = access.priority();
    const after = access.setPriority(z.array(z.string().trim()).max(10_000).parse(request.body));
    if (!isDeepStrictEqual(before, after)) record('changed', `Priority queue changed${counted(before, after)}`);
    return after;
  });
}
