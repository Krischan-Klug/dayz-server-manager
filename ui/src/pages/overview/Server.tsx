import type { Status } from '../../../../src/shared/types';
import { api } from '../../api';
import { Card, formatDuration, ServerStatus } from '../../components';
import { useLoad } from '../../hooks';
import { ServerIcon } from '../../icons';

/** The facts about the server; its actions are in the page header. */
export function ServerCard({ status }: { status: Status }) {
  const { data: config } = useLoad(api.config);

  return (
    <Card title="Server" icon={ServerIcon}>
      <dl className="facts">
        <div>
          <dt>State</dt>
          <dd>
            <ServerStatus status={status} />
          </dd>
        </div>
        <div>
          <dt>Uptime</dt>
          <dd>{status.startedAt ? formatDuration(status.startedAt) : '–'}</dd>
        </div>
        <div>
          <dt>Players</dt>
          <dd>
            {status.players.length} / {config?.instance.maxPlayers ?? '–'}
          </dd>
        </div>
        <div>
          <dt>Mission</dt>
          <dd className="mono">{config?.content.mission ?? '–'}</dd>
        </div>
      </dl>
    </Card>
  );
}
