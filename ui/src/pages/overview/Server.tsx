import { formatDuration } from '../../../../src/shared/format';
import { useNow } from '../../async';
import { Card, ServerStatus } from '../../components';
import { ServerIcon } from '../../icons';
import { useReachable, useStatus } from '../../status';

/** The facts about the server; its actions are in the page header. */
export function ServerCard() {
  const status = useStatus();
  const reachable = useReachable();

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
          <dd>{status?.startedAt ? <Uptime since={status.startedAt} /> : '–'}</dd>
        </div>
        <div>
          <dt>Players</dt>
          <dd>
            {status?.players.length ?? '–'} / {status?.maxPlayers ?? '–'}
          </dd>
        </div>
        <div>
          <dt>Mission</dt>
          <dd className="mono">{status?.mission ?? '–'}</dd>
        </div>
      </dl>
    </Card>
  );
}

/** Ticks on its own: the status, and so the card, does not change while the server just runs. */
function Uptime({ since }: { since: string }) {
  return <>{formatDuration(useNow(30_000) - Date.parse(since))}</>;
}
