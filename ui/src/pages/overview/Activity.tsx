import { useId, useState } from 'react';
import { EVENT_HISTORY, type EventType, type Finding, type ServerEvent } from '../../../../src/shared/types';
import { api } from '../../api';
import { Badge, Button, Card, Empty, formatWhen, Help, IconButton, Loading, plural, RetryBanner, type Tone } from '../../components';
import { useAction, useCan, useLoad } from '../../hooks';
import { DownloadIcon, HistoryIcon, RefreshIcon } from '../../icons';

const PAGE = 20;
const REFRESH_MS = 15_000;

const EVENT_TONES: Record<EventType, Tone> = {
  started: 'ok',
  stopped: 'muted',
  restarted: 'info',
  crashed: 'error',
  'start-failed': 'error',
  killed: 'error',
  unresponsive: 'warn',
  responsive: 'ok',
  updated: 'info',
  'update-failed': 'error',
  backup: 'muted',
  restored: 'info',
  imported: 'info',
  kicked: 'warn',
  banned: 'warn',
  unbanned: 'muted',
  wiped: 'warn',
  changed: 'muted',
  'disk-low': 'warn',
};

/**
 * The events of the server, a crash with its report, and the config check as a status in the
 * header. The config is checked again after every server start.
 */
export function ActivityCard({ startedAt }: { startedAt: string | null }) {
  const [limit, setLimit] = useState(PAGE);
  const events = useLoad(() => api.events(limit), REFRESH_MS, limit);
  const checks = useLoad(api.checks, undefined, startedAt);
  const findings = checks.data?.content;
  /** Set once the user opens or closes the findings; until then they are open for an error */
  const [open, setOpen] = useState<boolean>();
  const expanded = findings !== undefined && findings.length > 0 && (open ?? findings.some(isError));
  const panel = useId();

  return (
    <Card
      title="Activity"
      icon={HistoryIcon}
      actions={
        <>
          {findings && <CheckStatus findings={findings} expanded={expanded} panel={panel} onToggle={() => setOpen(!expanded)} />}
          <Help>Config check: XML and JSON syntax, the economy files in cfgeconomycore.xml, loot types and flags, the shutdown message and the mod order.</Help>
          <IconButton icon={RefreshIcon} label="Check the config again" onClick={() => void checks.reload()} />
        </>
      }
    >
      {checks.error && <RetryBanner error={checks.error} onRetry={() => void checks.reload()} />}
      {findings && expanded && (
        <div id={panel} className="findings scroll-list">
          {findings.map((finding, index) => (
            <FindingRow key={index} finding={finding} />
          ))}
        </div>
      )}
      {events.error && <RetryBanner error={events.error} onRetry={() => void events.reload()} />}
      {!events.data ? (
        !events.error && <Loading />
      ) : events.data.length === 0 ? (
        <Empty>No events yet</Empty>
      ) : (
        <div className="scroll-list">
          <EventList events={events.data} />
          {events.data.length === limit && limit < EVENT_HISTORY && (
            <Button variant="ghost" className="show-more" onClick={() => setLimit(Math.min(limit + PAGE, EVENT_HISTORY))}>
              Show more
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}

const isError = (finding: Finding) => finding.severity === 'error';

/** "Config OK", or the number of problems in the tone of the worst, opening the findings. */
function CheckStatus({ findings, expanded, panel, onToggle }: { findings: Finding[]; expanded: boolean; panel: string; onToggle: () => void }) {
  if (findings.length === 0) return <Badge tone="ok">Config OK</Badge>;
  const errors = findings.filter(isError).length;
  const warnings = findings.length - errors;
  const detail = [errors > 0 && plural(errors, 'error'), warnings > 0 && plural(warnings, 'warning')].filter(Boolean).join(', ');
  return (
    <button type="button" className="badge-toggle" aria-expanded={expanded} aria-controls={panel} onClick={onToggle}>
      <Badge tone={errors > 0 ? 'error' : 'warn'} title={detail}>
        {plural(findings.length, 'problem')}
      </Badge>
    </button>
  );
}

function EventList({ events }: { events: ServerEvent[] }) {
  const reports = useCan('data');
  const { run, pending } = useAction();
  const copy = (name: string) => run(async () => navigator.clipboard.writeText(await api.crash(name)), 'Report copied');

  return (
    <ol className="events">
      {events.map((event, index) => {
        const report = reports ? event.report : undefined;
        return (
          <li key={`${event.at}-${index}`} className={report ? 'with-actions' : undefined}>
            <time dateTime={event.at}>{formatWhen(event.at)}</time>
            <Badge tone={EVENT_TONES[event.type]}>{event.type}</Badge>
            <span>
              {event.text}
              {event.by && <span className="hint"> · by {event.by}</span>}
            </span>
            {report && (
              <span className="row wrap">
                <Button variant="ghost" disabled={pending} onClick={() => void copy(report)}>
                  Copy report
                </Button>
                <a className="button ghost" href={api.crashUrl(report)} download>
                  <DownloadIcon />
                  Download
                </a>
              </span>
            )}
          </li>
        );
      })}
    </ol>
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
