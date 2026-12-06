import { Fragment, useId, useState } from 'react';
import { EVENT_GROUPS, EVENT_HISTORY, EVENT_INFO, type EventGroup, type Severity } from '../../../../src/shared/events';
import { plural } from '../../../../src/shared/format';
import { type ConfigCheck, type Finding, type ServerEvent } from '../../../../src/shared/types';
import { api } from '../../api';
import { useAction, useLoad } from '../../async';
import { Badge, Button, ButtonLink, Card, Chip, Help, IconButton, Loaded, RetryBanner, type Tone } from '../../components';
import { Dialog } from '../../dialog';
import { byDay, formatDateTime, formatTime } from '../../format';
import { DownloadIcon, HistoryIcon, RefreshIcon } from '../../icons';
import { useCan } from '../../session';

const PAGE = 20;
const REFRESH_MS = 15_000;

/** The same colours as the Discord embeds of the events. */
const SEVERITY_TONES: Record<Severity, Tone> = { neutral: 'muted', good: 'ok', warning: 'warn', failure: 'error' };

/** What the header shows while the config cannot be checked. */
const UNCHECKED: Record<Exclude<ConfigCheck['state'], 'checked'>, { label: string; title: string }> = {
  'not-installed': { label: 'Nothing to check yet', title: 'The config is checked once the server is installed' },
  busy: { label: 'Check paused', title: 'The config is checked again once the current operation is done' },
};

/**
 * The events of the server by day, filtered by group, a crash with its report, and the config
 * check as a status in the header. `checkKey` changes whenever the config has to be checked again:
 * after a server start, and when an operation or the install begins or ends.
 */
export function ActivityCard({ checkKey }: { checkKey: string }) {
  const [group, setGroup] = useState<EventGroup>();
  const [limit, setLimit] = useState(PAGE);
  const events = useLoad(() => api.events(limit, group), { every: REFRESH_MS, key: `${group}:${limit}` });
  const checks = useLoad(api.checks, { key: checkKey });
  const check = checks.data;
  const findings = check?.state === 'checked' ? check.findings : undefined;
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
          {check && check.state !== 'checked' && (
            <Badge tone="muted" title={UNCHECKED[check.state].title}>
              {UNCHECKED[check.state].label}
            </Badge>
          )}
          <Help topic="Config check">Config check: XML and JSON syntax, the economy files in cfgeconomycore.xml, loot types and flags, the shutdown message and the mod order.</Help>
          <IconButton icon={RefreshIcon} label="Check the config again" onClick={() => void checks.reload()} />
        </>
      }
    >
      {checks.error && <RetryBanner error={checks.error} onRetry={() => void checks.reload()} />}
      {findings && expanded && (
        <div id={panel} className="findings divided scroll-list">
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
      <Loaded state={events} empty={group ? `No ${group} events` : 'No events yet'}>
        {(list) => (
          <div className="scroll-list">
            <EventList events={list} />
            {list.length === limit && limit < EVENT_HISTORY && (
              <Button variant="ghost" className="show-more" onClick={() => setLimit(Math.min(limit + PAGE, EVENT_HISTORY))}>
                Show more
              </Button>
            )}
          </div>
        )}
      </Loaded>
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

/** The clipboard is only there in a secure context: over HTTPS or on localhost, not on a plain http:// address. */
const canCopy = () => window.isSecureContext && navigator.clipboard !== undefined && typeof ClipboardItem !== 'undefined';

/**
 * Copies a report that is still loading. The clipboard is written within the click and given the
 * text as a promise: Safari refuses a write that starts only after an await.
 */
const copyReport = (name: string) =>
  navigator.clipboard.write([new ClipboardItem({ 'text/plain': api.crash(name).then((text) => new Blob([text], { type: 'text/plain' })) })]);

/** One row per event: clock time, group tagged in its severity, the sentence, the user. */
function EventList({ events }: { events: ServerEvent[] }) {
  const reports = useCan('data');
  const { run, pending } = useAction();
  const [shown, setShown] = useState<string>();
  const copy = (name: string) => run(() => copyReport(name), 'Report copied');

  // Newest first, by local day.
  const days = byDay(events).map(({ day, items: ofDay }) => (
    <Fragment key={day}>
      <h3 className="event-day">{day}</h3>
      <ol className="events divided bare-list">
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
                  {canCopy() ? (
                    <Button variant="ghost" disabled={pending} onClick={() => void copy(report)}>
                      Copy report
                    </Button>
                  ) : (
                    <Button variant="ghost" onClick={() => setShown(report)}>
                      Show report
                    </Button>
                  )}
                  <ButtonLink variant="ghost" icon={DownloadIcon} href={api.crashUrl(report)} download>
                    Download
                  </ButtonLink>
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </Fragment>
  ));
  return (
    <>
      {days}
      {shown && <ReportDialog name={shown} onClose={() => setShown(undefined)} />}
    </>
  );
}

/** A crash report as selectable text, where the clipboard cannot be used. */
function ReportDialog({ name, onClose }: { name: string; onClose: () => void }) {
  const report = useLoad(() => api.crash(name), { key: name });
  return (
    <Dialog title="Crash report" wide onClose={onClose}>
      <Loaded state={report}>{(text) => <pre className="output code-box">{text}</pre>}</Loaded>
      <div className="row right">
        <ButtonLink variant="ghost" icon={DownloadIcon} href={api.crashUrl(name)} download>
          Download
        </ButtonLink>
        <Button data-autofocus onClick={onClose}>
          Close
        </Button>
      </div>
    </Dialog>
  );
}

function FindingRow({ finding }: { finding: Finding }) {
  return (
    <div className="finding">
      <span className={`group-label severity ${finding.severity}`}>{finding.severity}</span>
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
            <ul className="names mono bare-list">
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
