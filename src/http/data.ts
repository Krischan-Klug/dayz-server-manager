import { Readable } from 'node:stream';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import { PACKAGE_LABEL_MAX } from '../shared/limits.js';
import {
  BACKUP_PARTS,
  WIPE_SCOPES,
  type Backup,
  type ConfigPackage,
  type FileComparison,
  type ImportRequest,
  type RestoreRequest,
  type StagedPackage,
} from '../shared/types.js';
import { allow } from './access.js';
import { detached, download, nameParams, pathQuery, type Services } from './routes.js';

const importRequest = z.object({ files: z.array(z.string()), keepWorld: z.boolean() }) satisfies z.ZodType<ImportRequest>;
const restoreRequest = z.object({ parts: z.array(z.enum(BACKUP_PARTS)).min(1) }) satisfies z.ZodType<RestoreRequest>;

/** The body of an archive upload, as a stream. */
function uploaded(request: FastifyRequest): Readable {
  if (!(request.body instanceof Readable)) throw new HttpError(400, 'Expected a .tar.gz file');
  return request.body;
}

/** The data: config packages, world backups and wipes. */
export function dataRoutes(app: FastifyInstance, { packages, backups, controller, maintenance, events }: Services): void {
  const { record } = events;
  /**
   * Refuses while an operation runs: it may use the archive about to be deleted (a restore, an
   * import), and while the game is updated the mission folder a package carries is set aside.
   */
  const ensureIdle = () => {
    if (controller.busy) throw new HttpError(409, 'Another operation is in progress; try again once it is done');
  };

  // --- Config packages -----------------------------------------------------

  app.get('/api/packages', allow('data'), async (): Promise<ConfigPackage[]> => packages.list());

  app.post('/api/packages', allow('data'), async (request): Promise<ConfigPackage> => {
    const { label } = z.object({ label: z.string().trim().max(PACKAGE_LABEL_MAX).optional() }).parse(request.body ?? {});
    ensureIdle();
    const created = await packages.create(label);
    record('changed', `Config package created: ${created.name}`);
    return created;
  });

  app.get('/api/packages/:name/download', allow('data'), async (request, reply) => download(reply, packages.fileOf(nameParams.parse(request.params).name)));

  app.delete('/api/packages/:name', allow('data'), async (request) => {
    const { name } = nameParams.parse(request.params);
    ensureIdle();
    packages.remove(name);
    record('changed', `Config package deleted: ${name}`);
    return { ok: true };
  });

  app.get('/api/packages/staged', allow('data'), async (): Promise<StagedPackage> => ({ preview: packages.preview() }));

  /** Stages an uploaded package (raw archive body). */
  app.post('/api/packages/staged', allow('data'), async (request): Promise<StagedPackage> => ({ preview: await packages.stageUpload(uploaded(request)) }));

  /** Stages a package of the package list. */
  app.post('/api/packages/:name/stage', allow('data'), async (request): Promise<StagedPackage> => ({
    preview: await packages.stage(packages.fileOf(nameParams.parse(request.params).name)),
  }));

  app.get('/api/packages/staged/compare', allow('data'), async (request): Promise<FileComparison> => packages.compare(pathQuery.parse(request.query).path));

  app.post('/api/packages/staged/import', allow('data'), async (request, reply) => {
    const selection = importRequest.parse(request.body);
    packages.check(selection);
    return detached(reply, maintenance.manual(() => packages.import(selection, controller)));
  });

  app.delete('/api/packages/staged', allow('data'), async () => {
    packages.discard();
    return { ok: true };
  });

  // --- World backups -------------------------------------------------------

  app.get('/api/backups', allow('data'), async (): Promise<Backup[]> => backups.list());

  app.post('/api/backups', allow('data'), async (_request, reply) => detached(reply, maintenance.manual(() => backups.backUp(controller))));

  app.post('/api/backups/upload', allow('data'), async (request): Promise<Backup> => {
    const backup = await backups.upload(uploaded(request));
    record('changed', `Backup uploaded: ${backup.name}`);
    return backup;
  });

  app.get('/api/backups/:name/download', allow('data'), async (request, reply) => download(reply, backups.fileOf(nameParams.parse(request.params).name)));

  app.post('/api/backups/:name/restore', allow('data'), async (request, reply) => {
    const { name } = nameParams.parse(request.params);
    const { parts } = restoreRequest.parse(request.body);
    await backups.check(name, parts);
    return detached(reply, maintenance.manual(() => backups.restore(name, parts, controller)));
  });

  app.delete('/api/backups/:name', allow('data'), async (request) => {
    const { name } = nameParams.parse(request.params);
    ensureIdle();
    backups.remove(name);
    record('changed', `Backup deleted: ${name}`);
    return { ok: true };
  });

  app.post('/api/world/wipe', allow('data'), async (request, reply) => {
    const { scope } = z.object({ scope: z.enum(WIPE_SCOPES) }).parse(request.body);
    return detached(reply, maintenance.manual(() => backups.wipe(scope, controller)));
  });
}
