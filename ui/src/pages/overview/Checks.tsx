import type { ReactNode } from 'react';
import type { Finding } from '../../../../src/shared/types';
import { api } from '../../api';
import { Badge, Banner, Card, formatDateTime, IconButton, Loading, plural } from '../../components';
import { useLoad } from '../../hooks';
import { CheckIcon, RefreshIcon } from '../../icons';

/** The config check and the game's report of its last start. Loaded again after every server start. */
export function ChecksCard({ startedAt }: { startedAt: string | null }) {
  const { data, error, reload } = useLoad(api.checks, undefined, startedAt);

  return (
    <Card title="Checks" icon={CheckIcon} actions={<IconButton icon={RefreshIcon} label="Check again" onClick={() => void reload()} />}>
      {error && <Banner kind="error">{error}</Banner>}
      {!data ? (
        !error && <Loading />
      ) : (
        <div className="check-rows">
          <CheckRow label="Config files" findings={data.content} />
          {data.log ? (
            <CheckRow
              label="Last server start"
              detail={
                <>
                  <code>{data.log.file}</code>, {formatDateTime(data.log.modifiedAt)}
                </>
              }
              findings={data.log.findings}
            />
          ) : (
            <div className="check-row">
              <span className="grow">Last server start</span>
              <Badge tone="muted">No log</Badge>
            </div>
          )}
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
function CheckRow({ label, detail, findings }: { label: string; detail?: ReactNode; findings: Finding[] }) {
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
      {detail && <p className="hint file-path">{detail}</p>}
      {findings.map((finding, index) => (
        <div className="finding" key={index}>
          <span className={`severity ${finding.severity}`}>{finding.severity}</span>
          <div>
            {finding.message}
            {finding.count !== undefined && finding.count > 1 && <span className="hint"> × {finding.count}</span>}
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
