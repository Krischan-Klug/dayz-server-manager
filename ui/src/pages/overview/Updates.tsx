import { api } from '../../api';
import { Badge, Banner, Button, Card, formatWhen } from '../../components';
import { useAction, useCan, useRefreshStatus, useStatusOf } from '../../hooks';
import { DownloadIcon, RefreshIcon } from '../../icons';
import { isUp } from '../../ServerControls';

export function UpdatesCard() {
  const view = useStatusOf(({ status }) => status && { updates: status.updates, up: isUp(status) });
  const { run, pending } = useAction();
  const refresh = useRefreshStatus();
  const control = useCan('server');
  if (!view) return null;
  const { up } = view;
  const { checkedAt, checking, downloading, error, game, mods } = view.updates;
  const available = mods.filter((mod) => mod.available);
  const anything = game.available || available.length > 0;

  const check = async () => {
    if (await run(api.checkUpdates)) await refresh();
  };
  const apply = async () => {
    if (await run(api.applyUpdates, 'Restart requested for the updates')) await refresh();
  };

  return (
    <Card
      title="Updates"
      icon={DownloadIcon}
      actions={
        <>
          <span className="hint">
            {checking ? 'Checking …' : downloading ? 'Downloading mods …' : checkedAt ? `Checked ${formatWhen(checkedAt)}` : 'Not checked'}
          </span>
          {control && (
            <Button variant="ghost" icon={RefreshIcon} disabled={pending || checking} onClick={() => void check()}>
              Check
            </Button>
          )}
        </>
      }
    >
      {error && <Banner kind="error">{error}</Banner>}

      <ul className="update-list">
        <li>
          <div className="grow">
            <div>Game</div>
            <div className="hint">
              Build {game.installed ?? 'not installed'}
              {game.latest && game.latest !== game.installed && ` → ${game.latest}`}
            </div>
            {game.held && <div className="hint warn-text">{game.held}</div>}
          </div>
          {game.available ? <Badge tone="warn">Update available</Badge> : game.latest && <Badge tone="ok">Up to date</Badge>}
        </li>
        {mods.length > 0 && available.length === 0 && (
          <li>
            <div className="grow">Mods</div>
            {checkedAt && <Badge tone="ok">Up to date</Badge>}
          </li>
        )}
        {available.map((mod) => (
          <li key={mod.id}>
            <div className="grow">
              <div>{mod.title}</div>
              {mod.held && <div className="hint warn-text">{mod.held}</div>}
            </div>
            {mod.downloaded ? (
              <Badge tone="muted" title="Loads with the next start">
                Downloaded
              </Badge>
            ) : mod.installedAt ? (
              <Badge tone="warn">Update available</Badge>
            ) : (
              <Badge tone="info">Not downloaded</Badge>
            )}
          </li>
        ))}
      </ul>

      {anything && control && (
        <div className="row card-foot">
          <Button
            variant="primary"
            icon={DownloadIcon}
            disabled={pending || !up}
            title={up ? undefined : 'The server is not running'}
            onClick={() => void apply()}
          >
            Update and restart
          </Button>
        </div>
      )}
    </Card>
  );
}
