import type { ServerAction, Status } from '../../src/shared/types';
import { api } from './api';
import { Badge, Button, plural, ServerStatus } from './components';
import { useConfirm } from './confirm';
import { useAction, useRefreshStatus, useStatus } from './hooks';
import { RestartIcon, StartIcon, StopIcon } from './icons';

const QUESTIONS = {
  stop: { title: 'Stop the server?', action: 'Stop' },
  restart: { title: 'Restart the server?', action: 'Restart' },
} as const;

/** Starts, stops or restarts at once; asks first when that would drop players. */
function useServerAction() {
  const { run, pending } = useAction();
  const confirm = useConfirm();
  const refresh = useRefreshStatus();

  const act = async (action: ServerAction, status: Status) => {
    const online = status.players.length;
    if (action !== 'start' && online > 0) {
      const confirmed = await confirm({ ...QUESTIONS[action], message: `${plural(online, 'player')} online.`, danger: true });
      if (!confirmed) return;
    }
    if (await run(() => api.action(action))) await refresh();
  };

  return { act, pending };
}

export const isUp = (status: Status) => status.state === 'running' || status.state === 'starting';

/** The server state and its actions, in the header of every page. */
export function ServerControls() {
  const status = useStatus();
  const { act, pending } = useServerAction();
  if (!status) return <ServerStatus status={status} />;

  const locked = pending || status.busy;
  const up = isUp(status);

  return (
    <div className="server-controls">
      <ServerStatus status={status} />
      {/* The Restart button next to it is the action that clears it. */}
      {up && status.restartNeeded && (
        <Badge tone="warn" title="Saved changes apply with the next start">
          Restart needed
        </Badge>
      )}
      <div className="row">
        {up ? (
          <>
            <Button icon={RestartIcon} disabled={locked} onClick={() => void act('restart', status)}>
              Restart
            </Button>
            <Button icon={StopIcon} disabled={locked} onClick={() => void act('stop', status)}>
              Stop
            </Button>
          </>
        ) : (
          <Button
            icon={StartIcon}
            disabled={locked || status.state !== 'stopped' || (!status.installed && !status.steamConfigured)}
            onClick={() => void act('start', status)}
          >
            {status.installed ? 'Start' : 'Install and start'}
          </Button>
        )}
      </div>
    </div>
  );
}
