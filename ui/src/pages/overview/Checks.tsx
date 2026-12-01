import type { Finding } from '../../../../src/shared/types';
import { api } from '../../api';
import { Badge, Card, Help, IconButton, Loading, plural, RetryBanner } from '../../components';
import { useLoad } from '../../hooks';
import { CheckIcon, RefreshIcon } from '../../icons';

function summaryOf(findings: Finding[]) {
  if (findings.length === 0) return <Badge tone="ok">All good</Badge>;
  const errors = findings.filter((finding) => finding.severity === 'error').length;
  const warnings = findings.length - errors;
  const text = [errors > 0 && plural(errors, 'error'), warnings > 0 && plural(warnings, 'warning')].filter(Boolean).join(', ');
  return <Badge tone={errors > 0 ? 'error' : 'warn'}>{text}</Badge>;
}

/** The config files as the server will run with them. Checked again after every server start. */
export function ChecksCard({ startedAt }: { startedAt: string | null }) {
  const { data, error, reload } = useLoad(api.checks, undefined, startedAt);
  const findings = data?.content;

  return (
    <Card
      title={
        <>
          Config check
          <Help>XML and JSON syntax, the economy files in cfgeconomycore.xml, loot types and flags, the shutdown message and the mod order.</Help>
        </>
      }
      icon={CheckIcon}
      actions={<IconButton icon={RefreshIcon} label="Check again" onClick={() => void reload()} />}
    >
      {error && <RetryBanner error={error} onRetry={() => void reload()} />}
      {!findings ? (
        !error && <Loading />
      ) : (
        <>
          <p className="status-line">{summaryOf(findings)}</p>
          {findings.length > 0 && (
            <div className="scroll-list">
              {findings.map((finding, index) => (
                <FindingRow key={index} finding={finding} />
              ))}
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function FindingRow({ finding }: { finding: Finding }) {
  return (
    <div className="finding">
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
  );
}
