import { Card, formatDuration, ServerStatus } from '../../components';
import { useConfig, useReachable, useStatus } from '../../hooks';
import { ServerIcon } from '../../icons';

/** The facts about the server; its actions are in the page header. */
export function ServerCard() {
  const status = useStatus();
  const reachable = useReachable();
  const { config } = useConfig();

  return (
    <Card title="Server" icon={ServerIcon}>
      <dl className="facts">
        <div>
          <dt>State</dt>
          <dd>
            <ServerStatus status={status} reachable={reachable} />
          </dd>
        </div>
        <div>
          <dt>Uptime</dt>
          <dd>{status?.startedAt ? formatDuration(status.startedAt) : '–'}</dd>
        </div>
        <div>
          <dt>Players</dt>
          <dd>
            {status?.players.length ?? '–'} / {config?.instance.maxPlayers ?? '–'}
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
