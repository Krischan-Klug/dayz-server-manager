import type { CrashReport, Finding } from '../../../../src/shared/types';
import { api } from '../../api';
import { Badge, Banner, Button, Card, formatWhen, IconButton, Loading, plural } from '../../components';
import { useAction, useLoad } from '../../hooks';
import { CheckIcon, DownloadIcon, RefreshIcon } from '../../icons';

/** The config check and the crash reports. Loaded again after every server start. */
export function ChecksCard({ startedAt }: { startedAt: string | null }) {
  const checks = useLoad(api.checks, undefined, startedAt);
  const crashes = useLoad(api.crashes, undefined, startedAt);
  const reload = () => Promise.all([checks.reload(), crashes.reload()]);
  const error = checks.error ?? crashes.error;

  return (
    <Card title="Checks" icon={CheckIcon} actions={<IconButton icon={RefreshIcon} label="Check again" onClick={() => void reload()} />}>
      {error && <Banner kind="error">{error}</Banner>}
      {!checks.data || !crashes.data ? (
        !error && <Loading />
      ) : (
        <div className="check-rows">
          <CheckRow label="Config files" findings={checks.data.content} />
          <CrashRows crashes={crashes.data} />
        </div>
      )}
    </Card>
  );
}

function summaryOf(findings: Finding[]) {
  const errors = findings.filter((finding) => finding.severity === 'error').length;
  const warnings = findings.length - errors;
  const text = [errors > 0 && plural(errors, 'error'), warnings > 0 && plural(warnings, 'warning')].filter(Boolean).join(', ');
  return <Badge tone={errors > 0 ? 'error' : 'warn'}>{text}</Badge>;
}

/** One check: its result, expanding to the findings. */
function CheckRow({ label, findings }: { label: string; findings: Finding[] }) {
  if (findings.length === 0) {
    return (
      <div className="check-row">
        <span className="grow">{label}</span>
        <Badge tone="ok">All good</Badge>
      </div>
    );
  }

  return (
    <details className="check-row">
      <summary>
        <span className="grow">{label}</span>
        {summaryOf(findings)}
      </summary>
      {findings.map((finding, index) => (
        <div className="finding" key={index}>
          <span className={`severity ${finding.severity}`}>{finding.severity}</span>
          <div>
            {finding.message}
            {finding.file && (
              <div className="file-path hint">
                {finding.file}
                {finding.line !== undefined && `:${finding.line}`}
              </div>
            )}
            {finding.items && finding.items.length > 0 && (
              <details>
                <summary className="hint">{plural(finding.items.length, 'name')}</summary>
                <ul className="names mono">
                  {finding.items.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        </div>
      ))}
    </details>
  );
}

/** The crash reports, newest first: copied as Markdown or downloaded. */
function CrashRows({ crashes }: { crashes: CrashReport[] }) {
  const { run, pending } = useAction();

  if (crashes.length === 0) {
    return (
      <div className="check-row">
        <span className="grow">Crashes</span>
        <Badge tone="muted">No crashes</Badge>
      </div>
    );
  }

  const copy = (name: string) => run(async () => navigator.clipboard.writeText(await api.crash(name)), 'Report copied');

  return (
    <details className="check-row">
      <summary>
        <span className="grow">Crashes</span>
        <Badge tone="error">
          {crashes.length} {crashes.length === 1 ? 'crash' : 'crashes'}
        </Badge>
      </summary>
      <ol className="events">
        {crashes.map((crash) => (
          <li key={crash.name}>
            <time dateTime={crash.at}>{formatWhen(crash.at)}</time>
            <Badge tone="error">{crash.exit}</Badge>
            <span className="row">
              <span className="grow hint">after {crash.uptime}</span>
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
    </details>
  );
}
