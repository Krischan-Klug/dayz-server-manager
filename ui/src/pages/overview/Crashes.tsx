import { api } from '../../api';
import { Badge, Button, Card, Empty, formatWhen, Loading, RetryBanner } from '../../components';
import { useAction, useLoad } from '../../hooks';
import { CrashIcon, DownloadIcon } from '../../icons';

/** The crash reports, newest first, to copy as Markdown or download. Loaded again after every server start. */
export function CrashesCard({ startedAt }: { startedAt: string | null }) {
  const { data: crashes, error, reload } = useLoad(api.crashes, undefined, startedAt);
  const { run, pending } = useAction();

  const copy = (name: string) => run(async () => navigator.clipboard.writeText(await api.crash(name)), 'Report copied');

  return (
    <Card title="Crashes" icon={CrashIcon} actions={crashes && crashes.length > 0 && <span className="hint">{crashes.length}</span>}>
      {error && <RetryBanner error={error} onRetry={() => void reload()} />}
      {!crashes ? (
        !error && <Loading />
      ) : crashes.length === 0 ? (
        <Empty>No crashes</Empty>
      ) : (
        <ol className="events scroll-list">
          {crashes.map((crash) => (
            <li key={crash.name} className="crash">
              <time dateTime={crash.at}>{formatWhen(crash.at)}</time>
              <Badge tone="error">{crash.exit}</Badge>
              <span className="hint">after {crash.uptime}</span>
              <span className="row">
                <Button variant="ghost" disabled={pending} onClick={() => void copy(crash.name)}>
                  Copy report
                </Button>
                <a className="button ghost" href={api.crashUrl(crash.name)} download>
                  <DownloadIcon />
                  Download
                </a>
              </span>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
