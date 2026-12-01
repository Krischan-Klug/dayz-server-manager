import { useState } from 'react';
import type { EventType } from '../../../../src/shared/types';
import { api } from '../../api';
import { Badge, Banner, Button, Card, Empty, formatWhen, Loading, type Tone } from '../../components';
import { useLoad } from '../../hooks';
import { HistoryIcon } from '../../icons';

const PAGE = 15;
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
};

export function HistoryCard() {
  const [limit, setLimit] = useState(PAGE);
  const { data: events, error } = useLoad(() => api.events(limit), REFRESH_MS, limit);
  const more = events !== undefined && events.length === limit && limit < MAX;

  return (
    <Card title="History" icon={HistoryIcon}>
      {error && <Banner kind="error">{error}</Banner>}
      {!events && !error && <Loading />}
      {events?.length === 0 && <Empty>No events</Empty>}
      {events && events.length > 0 && (
        <ol className="events">
          {events.map((event, index) => (
            <li key={`${event.at}-${index}`}>
              <time dateTime={event.at}>{formatWhen(event.at)}</time>
              <Badge tone={EVENT_TONES[event.type]}>{event.type}</Badge>
              <span>{event.text}</span>
            </li>
          ))}
        </ol>
      )}
      {more && (
        <div className="row">
          <Button variant="ghost" onClick={() => setLimit(Math.min(limit + PAGE * 2, MAX))}>
            Show more
          </Button>
        </div>
      )}
    </Card>
  );
}
