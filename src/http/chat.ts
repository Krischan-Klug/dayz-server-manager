import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { chatFormats } from '../modules/registry.js';
import { ChatLogs } from '../players/chat.js';
import { activeModules } from '../shared/modules.js';
import type { ChatLog, ChatRun } from '../shared/types.js';
import { allow } from './access.js';
import { download, type Services } from './routes.js';

/** An admin log by its file name, as the log files list it */
const runParams = z.object({ name: z.string().regex(/^[^/\\]+\.adm$/i, 'not an admin log') });

/** The chat of each run of the game, read from its admin log: `/api/players/chat/...`. */
export function chatRoutes(app: FastifyInstance, { logFiles, store }: Services): void {
  const chat = new ChatLogs(logFiles, () => chatFormats(activeModules(store.load().content)));

  app.get('/api/players/chat', allow('players'), async (): Promise<ChatRun[]> => chat.runs());

  app.get('/api/players/chat/:name', allow('players'), async (request): Promise<ChatLog> => chat.messages(runParams.parse(request.params).name));

  /** As text, `HH:MM:SS [Channel] Name: text`, for reading elsewhere. */
  app.get('/api/players/chat/:name/download', allow('players'), async (request, reply) => {
    const { name } = runParams.parse(request.params);
    return download(reply, `${name.replace(/\.adm$/i, '')}-chat.txt`, 'text/plain; charset=utf-8', await chat.text(name));
  });
}
