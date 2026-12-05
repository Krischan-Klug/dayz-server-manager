import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { EVENT_GROUPS, EVENT_HISTORY } from '../shared/events.js';
import { can } from '../shared/roles.js';
import { METRIC_RANGES, type LogChunk, type LogEntry, type LogFile, type LogSearch, type Metrics } from '../shared/types.js';
import { allow } from './access.js';
import { download, nameParams, type Services } from './routes.js';

const SSE_HEARTBEAT_MS = 25_000;
/** How far a live log client may fall behind before its stream is ended */
const SSE_MAX_BEHIND = 1024 * 1024;

/** Parts of a log file: 256 KB by default, at most 1 MB */
const logRange = z.object({
  before: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(1024 * 1024).default(256 * 1024),
});

/** What the server did and does: the history, the metrics, the live log, the log files and the crash reports. */
export function monitoringRoutes(app: FastifyInstance, { auth, events, crashes, metrics, log, logFiles }: Services): void {
  app.get('/api/events', allow('view'), async (request) => {
    const { limit, group } = z
      .object({ limit: z.coerce.number().int().min(1).max(EVENT_HISTORY).default(50), group: z.enum(EVENT_GROUPS).optional() })
      .parse(request.query);
    // A crash keeps its report only while the report is kept.
    return events.list(limit, group).map(({ report, ...event }) => (report && crashes.has(report) ? { ...event, report } : event));
  });

  app.get('/api/metrics', allow('view'), async (request): Promise<Metrics> => {
    const { range } = z.object({ range: z.enum(METRIC_RANGES).default('1h') }).parse(request.query);
    return metrics.query(range);
  });

  /**
   * The manager's log and the game's output as Server-Sent Events: the retained lines first, then
   * live. Each write checks the session again, so a user who was removed, lost the permission or
   * was signed out stops receiving; and a client that falls more than `SSE_MAX_BEHIND` behind is
   * dropped instead of buffered without end. Either way the stream ends, and the browser's
   * EventSource reconnects through the access check and gets the retained lines again.
   */
  app.get('/api/logs/live', allow('view'), (request, reply) => {
    const { cookie } = request.headers;
    reply.hijack();
    const response = reply.raw;
    response.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
    });
    const allowed = () => {
      const user = auth.user(cookie);
      return user !== null && can(user.role, 'view');
    };
    let limit = Infinity;
    const write = (chunk: string) => {
      if (response.writableEnded) return;
      if (!allowed() || response.writableLength > limit) return end();
      response.write(chunk);
    };
    const send = (entry: LogEntry) => write(`data: ${JSON.stringify(entry)}\n\n`);
    const unsubscribe = log.subscribe(send);
    const heartbeat = setInterval(() => write(': ping\n\n'), SSE_HEARTBEAT_MS);
    function end() {
      unsubscribe();
      clearInterval(heartbeat);
      if (!response.writableEnded) response.end();
    }
    request.raw.on('close', end);
    log.retained().forEach(send);
    // Measured after the retained lines, which are bounded: only the live ones may not pile up.
    limit = response.writableLength + SSE_MAX_BEHIND;
  });

  /** The game's log files. */
  app.get('/api/logs', allow('view'), async (): Promise<LogFile[]> => logFiles.list());

  /** Whole lines ending at byte `before`, the end of the file without it. */
  app.get('/api/logs/:name', allow('view'), async (request): Promise<LogChunk> => {
    const { before, limit } = logRange.parse(request.query);
    return logFiles.read(nameParams.parse(request.params).name, before, limit);
  });

  app.get('/api/logs/:name/search', allow('view'), async (request): Promise<LogSearch> => {
    const { q } = z.object({ q: z.string().min(1).max(200) }).parse(request.query);
    return logFiles.search(nameParams.parse(request.params).name, q);
  });

  app.get('/api/logs/:name/download', allow('view'), async (request, reply) => {
    const { name } = nameParams.parse(request.params);
    return download(reply, name, 'text/plain; charset=utf-8', await logFiles.stream(name));
  });

  /** A crash report as Markdown, for the UI to show and for a download link alike. */
  app.get('/api/crashes/:name', allow('data'), async (request, reply) =>
    download(reply, crashes.fileOf(nameParams.parse(request.params).name), 'text/markdown; charset=utf-8'),
  );
}
