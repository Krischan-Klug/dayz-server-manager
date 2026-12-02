import { Fragment, useId, useState } from 'react';
import { EVENT_GROUPS, EVENT_INFO, type EventGroup, type Severity } from '../../../../src/shared/hooks';
import { EVENT_HISTORY, type Finding, type ServerEvent } from '../../../../src/shared/types';
import { api } from '../../api';
import { Badge, Button, Card, Chip, Empty, formatDateTime, formatDay, formatTime, Help, IconButton, Loading, plural, RetryBanner, type Tone } from '../../components';
import { useAction, useCan, useLoad } from '../../hooks';
import { DownloadIcon, HistoryIcon, RefreshIcon } from '../../icons';

const PAGE = 20;
const REFRESH_MS = 15_000;

/** The same colours as the Discord embeds of the events. */
const SEVERITY_TONES: Record<Severity, Tone> = { neutral: 'muted', good: 'ok', warning: 'warn', failure: 'error' };

/**
 * The events of the server by day, filtered by group, a crash with its report, and the config
 * check as a status in the header. The config is checked again after every server start.
 */
export function ActivityCard({ startedAt }: { startedAt: string | null }) {
  const [group, setGroup] = useState<EventGroup>();
  const [limit, setLimit] = useState(PAGE);
  const events = useLoad(() => api.events(limit, group), REFRESH_MS, `${group}:${limit}`);
  const checks = useLoad(api.checks, undefined, startedAt);
  const findings = checks.data?.content;
  /** Set once the user opens or closes the findings; until then they are open for an error */
  const [open, setOpen] = useState<boolean>();
  const expanded = findings !== undefined && findings.length > 0 && (open ?? findings.some(isError));
  const panel = useId();

  const filter = (next?: EventGroup) => {
    setGroup(next);
    setLimit(PAGE);
  };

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
      <div className="chips" role="group" aria-label="Category">
        <Chip on={!group} onClick={() => filter()}>
          All
        </Chip>
        {EVENT_GROUPS.map((candidate) => (
          <Chip key={candidate} on={candidate === group} onClick={() => filter(candidate)}>
            {candidate}
          </Chip>
        ))}
      </div>
      {events.error && <RetryBanner error={events.error} onRetry={() => void events.reload()} />}
      {!events.data ? (
        !events.error && <Loading />
      ) : events.data.length === 0 ? (
        <Empty>{group ? `No ${group} events` : 'No events yet'}</Empty>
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

/** Events newest first, split into runs of the same local day. */
function byDay(events: ServerEvent[]): { day: string; events: ServerEvent[] }[] {
  const days: { day: string; events: ServerEvent[] }[] = [];
  for (const event of events) {
    const day = formatDay(event.at);
    const last = days.at(-1);
    if (last?.day === day) last.events.push(event);
    else days.push({ day, events: [event] });
  }
  return days;
}

/** One row per event: clock time, group tagged in its severity, the sentence, the user. */
function EventList({ events }: { events: ServerEvent[] }) {
  const reports = useCan('data');
  const { run, pending } = useAction();
  const copy = (name: string) => run(async () => navigator.clipboard.writeText(await api.crash(name)), 'Report copied');

  return byDay(events).map(({ day, events: ofDay }) => (
    <Fragment key={day}>
      <h3 className="event-day">{day}</h3>
      <ol className="events">
        {ofDay.map((event, index) => {
          const report = reports ? event.report : undefined;
          const { group, label, severity } = EVENT_INFO[event.type];
          return (
            <li key={`${event.at}-${index}`}>
              <time dateTime={event.at} title={formatDateTime(event.at)}>
                {formatTime(event.at)}
              </time>
              <Badge tone={SEVERITY_TONES[severity]} title={`${label} (${event.type})`}>
                {group}
              </Badge>
              <span className="event-text">{event.text}</span>
              <span className="event-by">{event.by && <><span className="sr-only">by </span>{event.by}</>}</span>
              {report && (
                <span className="event-actions row wrap">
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
    </Fragment>
  ));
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
