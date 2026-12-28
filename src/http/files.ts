import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { syntaxError } from '../checks/syntax.js';
import { HttpError } from '../errors.js';
import type { FileSaved, FileText } from '../shared/types.js';
import { allow } from './access.js';
import { download, FILE_BODY, pathQuery, type Services } from './routes.js';

/** The config files of the mission folder and profiles/: the tree, reading, saving and deleting one. */
export function fileRoutes(app: FastifyInstance, { files, controller, events }: Services): void {
  const { record } = events;

  app.get('/api/files', allow('config'), async () => files.list());

  app.get('/api/files/content', allow('config'), async (request): Promise<FileText> => files.read(pathQuery.parse(request.query).path));

  /** Any file of the tree as a download, the version on the server: not the text open in an editor. */
  app.get('/api/files/download', allow('config'), async (request, reply) => download(reply, files.fileOf(pathQuery.parse(request.query).path), 'application/octet-stream'));

  /**
   * Saves the revision the editor loaded, or creates a new file with `revision: null`; a file
   * changed on the server meanwhile is refused with `stale`. XML and JSON that is not well-formed
   * is refused with the problem, unless `force` saves it anyway.
   */
  app.put('/api/files/content', allow('config', FILE_BODY), async (request): Promise<FileSaved> => {
    const { path: file, content, revision, force } = z
      .object({ path: z.string().min(1), content: z.string(), revision: z.string().min(1).nullable(), force: z.boolean().default(false) })
      .parse(request.body);
    const problem = force ? null : syntaxError(file, content);
    if (problem) {
      const where = problem.line === undefined ? '' : `Line ${problem.line}: `;
      throw new HttpError(422, `Invalid ${problem.kind}. ${where}${problem.message}`, { line: problem.line ?? null });
    }
    const saved = files.write(file, content, revision);
    controller.markRestartNeeded();
    record('changed', `File ${revision === null ? 'created' : 'saved'}: ${file}`);
    return { revision: saved };
  });

  app.delete('/api/files', allow('config'), async (request) => {
    const { path: file } = pathQuery.parse(request.query);
    files.remove(file);
    controller.markRestartNeeded();
    record('changed', `File deleted: ${file}`);
    return { ok: true };
  });
}
