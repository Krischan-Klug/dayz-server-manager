import { formatDuration } from '../../../../src/shared/format';
import { useNow } from '../../async';
import { Card } from '../../components';
import { ServerIcon } from '../../icons';
import { OperationProgress, ServerStatus } from '../../ServerStatus';
import { useCan } from '../../session';
import { useReachable, useStatus } from '../../status';

/** The facts about the server; its actions are in the page header. */
export function ServerCard() {
  const status = useStatus();
  const reachable = useReachable();
  /** What runs right now, shown in full below the facts */
  const operation = reachable && status?.runnerConnected ? status.operation : null;

  return (
    <Card title="Server" icon={ServerIcon}>
      <dl className="facts">
        <div>
          <dt>State</dt>
          <dd>
            <ServerStatus status={status} reachable={reachable} brief={operation !== null} />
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
      {operation !== null && <OperationProgress operation={operation} progress={status?.progress ?? null} />}
      {status && !status.installed && status.state === 'stopped' && !status.busy && <InstallHint />}
    </Card>
  );
}

/** The way to a first install, for those who can start it: nothing is downloaded before someone asks for it. */
function InstallHint() {
  const control = useCan('server');
  const data = useCan('data');
  if (!control) return null;
  return (
    <p className="hint">
      <strong>Install and start</strong> next to the server's state downloads the server (several gigabytes) and the mods.
      {data && (
        <>
          {' '}
          To take over an existing setup, <a href="#/config/export-import">import its config package</a> first.
        </>
      )}
    </p>
  );
}

/** Ticks on its own: the status, and so the card, does not change while the server just runs. */
function Uptime({ since }: { since: string }) {
  return <>{formatDuration(useNow(30_000) - Date.parse(since))}</>;
}
