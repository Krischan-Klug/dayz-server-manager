import { useState } from 'react';
import type { EventType } from '../../../../src/shared/types';
import { api } from '../../api';
import { Badge, Button, Card, Empty, formatWhen, Loading, RetryBanner, type Tone } from '../../components';
import { useLoad } from '../../hooks';
import { HistoryIcon } from '../../icons';

const PAGE = 20;
/** The server keeps at most this many. */
const MAX = 500;
const REFRESH_MS = 15_000;

const EVENT_TONES: Record<EventType, Tone> = {
  started: 'ok',
  stopped: 'muted',
  restarted: 'info',
  crashed: 'error',
  'start-failed': 'error',
  updated: 'info',
  'update-failed': 'error',
  backup: 'muted',
  restored: 'info',
  imported: 'info',
  kicked: 'warn',
  banned: 'warn',
  unbanned: 'muted',
  wiped: 'warn',
  'disk-low': 'warn',
};

/** About eight entries high; more scroll inside the card, and "Show more" loads them into the same list. */
export function HistoryCard() {
  const [limit, setLimit] = useState(PAGE);
  const { data: events, error, reload } = useLoad(() => api.events(limit), REFRESH_MS, limit);
  const more = events !== undefined && events.length === limit && limit < MAX;

  return (
    <Card title="History" icon={HistoryIcon}>
      {error && <RetryBanner error={error} onRetry={() => void reload()} />}
      {!events ? (
        !error && <Loading />
      ) : events.length === 0 ? (
        <Empty>No events</Empty>
      ) : (
        <div className="scroll-list">
          <ol className="events">
            {events.map((event, index) => (
              <li key={`${event.at}-${index}`}>
                <time dateTime={event.at}>{formatWhen(event.at)}</time>
                <Badge tone={EVENT_TONES[event.type]}>{event.type}</Badge>
                <span>
                  {event.text}
                  {event.by && <span className="hint"> · by {event.by}</span>}
                </span>
              </li>
            ))}
          </ol>
          {more && (
            <Button variant="ghost" className="show-more" onClick={() => setLimit(Math.min(limit + PAGE, MAX))}>
              Show more
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}
