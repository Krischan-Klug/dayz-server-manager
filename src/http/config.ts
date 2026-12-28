import { isDeepStrictEqual } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { WORKSHOP_MAX_PAGE } from '../shared/limits.js';
import type { ConfigCheck, ConfigState, ContentConfig, ResolvedMods } from '../shared/types.js';
import { allow } from './access.js';
import { contentChange, instanceChange } from './changes.js';
import { shortText, type Services } from './routes.js';

/** The config revision a save is based on */
const revisionField = z.string().min(1);

/** Instance settings a start writes into serverDZ.cfg or the launch arguments. */
const START_SETTINGS = ['name', 'maxPlayers', 'password', 'launchArgs'] as const;

/** The config: the instance settings and the content, the missions and mods to choose from, and the check of it all. */
export function configRoutes(app: FastifyInstance, { store, files, workshop, controller, events }: Services): void {
  const { record } = events;

  // Not the last valid version the rest of the manager goes on with: a file broken on disk is named here.
  app.get('/api/config', allow('config'), async (): Promise<ConfigState> => store.loadExact());

  app.put('/api/config/instance', allow('config'), async (request): Promise<ConfigState> => {
    const { revision, instance } = z.object({ revision: revisionField, instance: z.unknown() }).parse(request.body);
    const before = store.load().instance;
    const saved = store.saveInstance(instance, revision);
    if (START_SETTINGS.some((key) => !isDeepStrictEqual(before[key], saved[key]))) controller.markRestartNeeded();
    const change = instanceChange(before, saved);
    if (change) record('changed', change);
    return store.load();
  });

  app.put('/api/config/content', allow('config'), async (request): Promise<ConfigState> => {
    const { revision, content } = z.object({ revision: revisionField, content: z.unknown() }).parse(request.body);
    const before = store.load().content;
    const saved = store.saveContent(content, revision);
    // The mod lists are compared with those of the start, so that moving mods and putting them back needs no restart.
    const withoutMods = ({ mods, serverMods, ...rest }: ContentConfig) => rest;
    if (!isDeepStrictEqual(withoutMods(before), withoutMods(saved))) controller.markRestartNeeded();
    const change = contentChange(before, saved);
    if (change) record('changed', change);
    return store.load();
  });

  app.get('/api/missions', allow('config'), async () => files.missions());

  /** A Workshop mod or collection link or id. */
  app.post('/api/mods/resolve', allow('config'), async (request): Promise<ResolvedMods> => {
    const { input } = z.object({ input: shortText }).parse(request.body);
    return { items: await workshop.resolve(input) };
  });

  app.get('/api/workshop/search', allow('config'), async (request) => {
    const { q, page } = z
      .object({ q: z.string().trim().max(200).default(''), page: z.coerce.number().int().min(1).max(WORKSHOP_MAX_PAGE).default(1) })
      .parse(request.query);
    return workshop.search(q, page);
  });

  app.get('/api/checks', allow('view'), async (): Promise<ConfigCheck> => controller.configCheck());
}
