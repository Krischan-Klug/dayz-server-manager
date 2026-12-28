import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { EconomyOverview, EconomyPreview } from '../shared/types.js';
import { allow } from './access.js';
import { FILE_BODY, type Services } from './routes.js';

const economyFile = z.object({ folder: z.string().min(1), name: z.string().min(1) });
/** Where files go: a mod of the mod list by its id, or misc for null */
const economyTarget = z.object({ modId: z.string().min(1).nullable() });
/** A new file with its content, or a file of the mod's Workshop download by its path there */
const economyFileInput = z.union([
  economyTarget.extend({ name: z.string().min(1), content: z.string() }).strict(),
  z.object({ modId: z.string().min(1), path: z.string().min(1) }).strict(),
]);

/** The economy files the mission's cfgeconomycore.xml registers, by mod and in misc. */
export function economyRoutes(app: FastifyInstance, { economy, controller, events, store }: Services): void {
  const { record } = events;

  app.get('/api/economy', allow('config'), async (): Promise<EconomyOverview> => economy.overview());

  /** What a file would be when added, shown before it is: one of a mod's Workshop download, or one the browser has read. Changes nothing. */
  app.post('/api/economy/preview', allow('config', FILE_BODY), async (request): Promise<EconomyPreview> => {
    const input = economyFileInput.parse(request.body);
    return 'path' in input ? economy.previewShipped(input.modId, input.path) : economy.previewFile(input.modId, input.name, input.content);
  });

  /** Adds and registers a file in a mod's folder or in misc, or one from a mod's Workshop download. */
  app.post('/api/economy/files', allow('config', FILE_BODY), async (request): Promise<EconomyOverview> => {
    const input = economyFileInput.parse(request.body);
    if ('path' in input) {
      const { title } = economy.addShipped(input.modId, input.path);
      record('changed', `Economy file added from ${title}: ${path.posix.basename(input.path)}`);
    } else {
      const { folder } = economy.addFile(input.modId, input.name, input.content);
      record('changed', `Economy file added: ${folder}/${input.name}`);
    }
    controller.markRestartNeeded();
    return economy.overview();
  });

  /** Marks a file of a mod's Workshop download as not used, which hides it from the list, or as used again. Nothing the game reads changes. */
  app.post('/api/economy/unused', allow('config'), async (request): Promise<EconomyOverview> => {
    const { modId, path: file, unused } = z.object({ modId: z.string().min(1), path: z.string().min(1), unused: z.boolean() }).strict().parse(request.body);
    // A content.yaml that is invalid now, by a hand edit for instance, must not be overwritten with its last valid version.
    store.loadExact();
    const title = economy.setUnused(modId, file, unused);
    record('changed', `Economy file ${unused ? 'marked as not used' : 'used again'}: ${title} ${path.posix.basename(file)}`);
    return economy.overview();
  });

  app.delete('/api/economy/files', allow('config'), async (request) => {
    const { folder, name } = economyFile.parse(request.query);
    economy.removeFile(folder, name);
    controller.markRestartNeeded();
    record('changed', `Economy file removed: ${folder}/${name}`);
    return { ok: true };
  });

  /** Moves all files of a folder into a mod's folder or into misc. */
  app.post('/api/economy/folders/move', allow('config'), async (request): Promise<EconomyOverview> => {
    const { from, modId } = economyTarget.extend({ from: z.string().min(1) }).parse(request.body);
    const moved = economy.moveFolder(from, modId);
    controller.markRestartNeeded();
    record('changed', `Economy folder ${from} moved to ${moved.folder}`);
    return economy.overview();
  });

  app.post('/api/economy/vanilla', allow('config'), async (): Promise<EconomyOverview> => {
    const added = economy.addMissingVanilla();
    controller.markRestartNeeded();
    record('changed', `Vanilla types added: ${added.count} in ${added.file}`);
    return economy.overview();
  });
}
