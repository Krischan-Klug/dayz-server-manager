import { Banner, Card, Loading } from '../components';
import { useCan, useStatusOf } from '../hooks';
import { ChecksCard } from './overview/Checks';
import { CrashesCard } from './overview/Crashes';
import { HistoryCard } from './overview/History';
import { PerformanceCard } from './overview/Performance';
import { PlayersCard } from './overview/Players';
import { RestartCard } from './overview/Restart';
import { ServerCard } from './overview/Server';
import { UpdatesCard } from './overview/Updates';

/** Each card reads the part of the status it shows, so a change re-renders only that card. */
export function Overview() {
  const summary = useStatusOf(({ status }) =>
    status && { steamConfigured: status.steamConfigured, lastError: status.lastError, state: status.state, startedAt: status.startedAt },
  );
  const control = useCan('server');
  const accounts = useCan('accounts');
  const crashes = useCan('data');
  if (!summary) {
    return (
      <Card>
        <Loading />
      </Card>
    );
  }

  return (
    <div className="stack">
      {!summary.steamConfigured && control && (
        <Banner kind="warn">
          No Steam account: game updates and mods cannot be downloaded. {accounts && <a href="#/config/accounts">Add one</a>}
        </Banner>
      )}
      {/* A stopped server shows its error in the status itself. */}
      {summary.lastError && summary.state !== 'stopped' && <Banner kind="error">{summary.lastError}</Banner>}

      <div className="grid-3">
        <ServerCard />
        <RestartCard />
        <UpdatesCard />
      </div>
      <PerformanceCard />
      <div className="grid-2">
        <PlayersCard />
        <ChecksCard startedAt={summary.startedAt} />
      </div>
      <div className="grid-2">
        <HistoryCard />
        {crashes && <CrashesCard startedAt={summary.startedAt} />}
      </div>
    </div>
  );
}
