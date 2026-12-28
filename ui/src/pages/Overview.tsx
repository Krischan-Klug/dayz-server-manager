import { Banner, LoadingCard } from '../components';
import { useCan } from '../session';
import { useReachable, useRefreshStatus, useStatusOf } from '../status';
import { ActivityCard } from './overview/Activity';
import { EconomyNotice } from './overview/EconomyNotice';
import { PerformanceCard } from './overview/Performance';
import { RestartCard } from './overview/Restart';
import { ServerCard } from './overview/Server';
import { UpdatesCard } from './overview/Updates';
import './Overview.css';

/** Each card reads the part of the status it shows, so a change re-renders only that card. */
export function Overview() {
  const summary = useStatusOf(({ status }) =>
    status && {
      steamConfigured: status.steamConfigured,
      lastError: status.lastError,
      state: status.state,
      // Everything the config check depends on, besides the files themselves.
      checkKey: `${status.installed}:${status.busy}:${status.startedAt}`,
    },
  );
  const reachable = useReachable();
  const refresh = useRefreshStatus();
  const control = useCan('server');
  const accounts = useCan('accounts');
  if (!summary) return <LoadingCard error={reachable ? undefined : 'The manager does not answer.'} onRetry={() => void refresh()} />;

  return (
    <div className="stack">
      {!summary.steamConfigured && control && (
        <Banner kind="warn">
          No Steam account: game updates and mods cannot be downloaded. {accounts && <a href="#/config/access">Add one</a>}
        </Banner>
      )}
      {/* A stopped server shows its error in the status itself. */}
      {summary.lastError && summary.state !== 'stopped' && <Banner kind="error">{summary.lastError}</Banner>}
      <EconomyNotice />

      <div className="grid-3">
        <ServerCard />
        <RestartCard />
        <UpdatesCard />
      </div>
      <PerformanceCard />
      <ActivityCard checkKey={summary.checkKey} />
    </div>
  );
}
