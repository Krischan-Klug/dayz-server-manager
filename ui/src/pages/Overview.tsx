import { Banner, Card, Loading } from '../components';
import { useStatus } from '../hooks';
import { ChecksCard } from './overview/Checks';
import { HistoryCard } from './overview/History';
import { PlayersCard } from './overview/Players';
import { RestartCard } from './overview/Restart';
import { ServerCard } from './overview/Server';
import { UpdatesCard } from './overview/Updates';

export function Overview() {
  const status = useStatus();
  if (!status) {
    return (
      <Card>
        <Loading />
      </Card>
    );
  }

  return (
    <div className="stack">
      {!status.steamConfigured && (
        <Banner kind="warn">
          No Steam account: game updates and mods cannot be downloaded. <a href="#/config/accounts">Add one</a>
        </Banner>
      )}
      {/* A stopped server shows its error in the status itself. */}
      {status.lastError && status.state !== 'stopped' && <Banner kind="error">{status.lastError}</Banner>}

      <div className="grid-3">
        <ServerCard status={status} />
        <RestartCard status={status} />
        <UpdatesCard status={status} />
      </div>
      <div className="grid-2">
        <PlayersCard status={status} />
        <ChecksCard startedAt={status.startedAt} />
      </div>
      <HistoryCard />
    </div>
  );
}
