import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { LootContent, LootOverview, LootSave, LootType } from '../shared/types.js';
import { allow } from './access.js';
import { FILE_BODY, pathQuery, type Services } from './routes.js';

/** A name of a type or of a flag: it goes between quotes in the XML as it is. */
const xmlName = z.string().min(1).max(200).regex(/^[^"<>&\r\n]+$/, 'must not contain " < > & or line breaks');
/** Whole numbers as the game reads them; -1 is what quantmin and quantmax use for "none". */
const count = z.number().int().min(-1).max(2_147_483_647).nullable();

const lootType = z.object({
  name: xmlName,
  nominal: count,
  lifetime: count,
  restock: count,
  min: count,
  quantmin: count,
  quantmax: count,
  cost: count,
  flags: z
    .object({ countInCargo: z.boolean(), countInHoarder: z.boolean(), countInMap: z.boolean(), countInPlayer: z.boolean(), crafted: z.boolean(), deloot: z.boolean() })
    .nullable(),
  category: xmlName.nullable(),
  usage: z.array(xmlName).max(100),
  value: z.array(xmlName).max(100),
  tag: z.array(xmlName).max(100),
}) satisfies z.ZodType<LootType>;

const lootSave = z
  .object({
    path: z.string().min(1),
    revision: z.string().min(1),
    set: z.array(lootType).max(10_000),
    remove: z.array(xmlName).max(10_000),
  })
  .refine(({ set }) => new Set(set.map((type) => type.name)).size === set.length, { message: 'set: a name occurs twice' })
  .refine(({ set, remove }) => !set.some((type) => remove.includes(type.name)), { message: 'a type cannot be set and removed in one save' }) satisfies z.ZodType<LootSave>;

/** The loot types of the mission's types files: reading them and saving changes to single types. */
export function lootRoutes(app: FastifyInstance, { economy, controller, events }: Services): void {
  app.get('/api/loot', allow('config'), async (): Promise<LootOverview> => economy.lootOverview());

  app.get('/api/loot/types', allow('config'), async (request): Promise<LootContent> => economy.lootTypes(pathQuery.parse(request.query).path));

  /** Replaces, adds and removes types; a file changed since `revision` is refused with `stale`. */
  app.patch('/api/loot/types', allow('config', FILE_BODY), async (request): Promise<LootContent> => {
    const save = lootSave.parse(request.body);
    const { content, changed, added, removed } = economy.saveLoot(save);
    const parts = [changed > 0 && `${changed} changed`, added > 0 && `${added} added`, removed > 0 && `${removed} removed`].filter(Boolean);
    controller.markRestartNeeded();
    events.record('changed', `Loot types saved in ${save.path.split('/').slice(2).join('/')}: ${parts.join(', ') || 'nothing'}`);
    return content;
  });
}
