import type { ServerAction, Status } from '../../src/shared/types';
import { api } from './api';
import { useAction } from './async';
import { Badge, Button, MenuButton, ProgressBar } from './components';
import { useConfirm } from './dialog';
import { RestartIcon, StartIcon, StopIcon } from './icons';
import { ServerStatus, viewOf } from './ServerStatus';
import { useCan } from './session';
import { isUp, playersOnline, useReachable, useRefreshStatus, useStatus, useStatusOf } from './status';

/** The countdown of a restart announced from the Restart button; the in-game warnings follow the restart settings. */
const ANNOUNCED_RESTART_MINUTES = 5;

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
    const online = playersOnline(status.players.map((player) => player.name));
    if (action !== 'start' && online) {
      const confirmed = await confirm({ ...QUESTIONS[action], message: online, danger: true });
      if (!confirmed) return;
    }
    if (await run(() => api.action(action))) await refresh();
  };

  /** Plans a restart in a few minutes, which players are warned of in game. */
  const announce = async () => {
    if (await run(() => api.planRestart(ANNOUNCED_RESTART_MINUTES), `Restart planned in ${ANNOUNCED_RESTART_MINUTES} minutes`)) await refresh();
  };

  return { act, announce, pending };
}

/** The server state and its actions: in the header of every page, in the menu of a narrow window. Locked while the manager or the server container does not answer. */
export function ServerControls() {
  const status = useStatus();
  const reachable = useReachable();
  const { act, announce, pending } = useServerAction();
  const control = useCan('server');
  if (!status || !control) return <ServerStatus status={status} reachable={reachable} bar />;

  const locked = pending || status.busy || !reachable || !status.runnerConnected;
  const up = isUp(status);
  // An announced restart moves a later plan forward; one that comes sooner stays as it is.
  const plannedSooner = !!status.restart && Date.parse(status.restart.at) - Date.now() <= ANNOUNCED_RESTART_MINUTES * 60_000;

  return (
    <div className="server-controls">
      <ServerStatus status={status} reachable={reachable} bar />
      {/* The Restart button next to it is the action that clears it. */}
      {reachable && up && status.restartNeeded && (
        <Badge tone="warn" title="Saved changes apply with the next start">
          Restart needed
        </Badge>
      )}
      <div className="row">
        {up ? (
          <>
            <MenuButton
              icon={RestartIcon}
              label="Restart"
              disabled={locked}
              items={[
                { label: 'Restart now', hint: 'Players are dropped at once', onSelect: () => void act('restart', status) },
                {
                  label: `Restart in ${ANNOUNCED_RESTART_MINUTES} minutes`,
                  hint: plannedSooner ? 'The planned restart comes sooner' : 'Announced to players in game first',
                  disabled: plannedSooner,
                  onSelect: () => void announce(),
                },
              ]}
            />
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

/**
 * The server state in the header of a narrow window, whose controls are in the menu: a word unless
 * the server just runs, and the bar of a running operation along the header's edge.
 */
export function ServerBrief() {
  const status = useStatus();
  const reachable = useReachable();
  const { tone, label, busy } = viewOf(status, reachable);
  return (
    <>
      {tone !== 'ok' && <span className="server-brief ellipsis">{label}</span>}
      {busy && <ProgressBar progress={status?.progress ?? null} label={status?.operation ?? label} />}
    </>
  );
}

/** The one live region for the server state: it changes, and is announced, only when the state does. */
export function StatusAnnouncer() {
  const text = useStatusOf(({ status, reachable }) => {
    if (!reachable) return viewOf(status, reachable).label;
    return status ? `Server ${viewOf(status, reachable).label.toLowerCase()}` : '';
  });
  return (
    <div className="sr-only" role="status">
      {text}
    </div>
  );
}
