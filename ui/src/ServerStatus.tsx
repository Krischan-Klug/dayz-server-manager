// The server state as the header and the Overview show it.
import { measureOf } from '../../src/shared/progress';
import { STATE_LABELS, type Progress, type Status } from '../../src/shared/types';
import { classes, ProgressBar, type Tone } from './components';
import { formatWhen } from './format';

interface StatusView {
  tone: Tone;
  label: string;
  detail: string | null;
  /** An operation runs: `detail` is its current step, or its sentence while it names no step */
  busy: boolean;
}

/** What a running operation is doing right now, in one line. */
const stepOf = (status: Status) => status.progress?.step ?? status.operation;

/** The state in words and colour. */
export function viewOf(status: Status | undefined, reachable: boolean): StatusView {
  if (!reachable) return { tone: 'error', label: 'Manager unreachable', detail: 'Reconnecting …', busy: false };
  if (!status) return { tone: 'muted', label: 'Connecting', detail: null, busy: false };
  if (!status.runnerConnected) return { tone: 'error', label: 'Unreachable', detail: 'The server container does not answer', busy: false };
  switch (status.state) {
    case 'running':
      if (status.unresponsiveSince) return { tone: 'warn', label: 'Not responding', detail: `Since ${formatWhen(status.unresponsiveSince)}`, busy: false };
      return { tone: 'ok', label: STATE_LABELS.running, detail: status.rconConnected ? null : 'RCon not connected', busy: false };
    case 'starting':
    case 'stopping':
    case 'updating':
      return { tone: 'warn', label: STATE_LABELS[status.state], detail: stepOf(status), busy: true };
    case 'stopped':
      if (status.lastError) return { tone: 'error', label: 'Failed', detail: status.lastError, busy: false };
      if (status.busy) return { tone: 'warn', label: 'Busy', detail: stepOf(status), busy: true };
      return { tone: 'muted', label: status.installed ? STATE_LABELS.stopped : 'Not installed', detail: null, busy: false };
  }
}

interface ServerStatusProps {
  status: Status | undefined;
  reachable: boolean;
  /** Adds a bar for a running operation; where it sits is the stylesheet's (the page header draws it along its edge) */
  bar?: boolean;
  /** Leaves the step of a running operation to an `OperationProgress` next to it */
  brief?: boolean;
}

/** The server state as a coloured dot, a label and an optional second line. */
export function ServerStatus({ status, reachable, bar = false, brief = false }: ServerStatusProps) {
  const { tone, label, detail, busy } = viewOf(status, reachable);
  return (
    <div className={classes('server-status', `tone-${tone}`, busy && 'busy')}>
      <span className="dot" />
      <span className="server-status-text">
        <strong>{label}</strong>
        {detail && !(brief && busy) && (
          <span className="server-status-detail ellipsis" title={detail}>
            {detail}
          </span>
        )}
      </span>
      {bar && busy && <ProgressBar progress={status?.progress ?? null} label={status?.operation ?? label} />}
    </div>
  );
}

/** A running operation in full: its sentence, the current step, the bar and what SteamCMD measures. */
export function OperationProgress({ operation, progress }: { operation: string; progress: Progress | null }) {
  const measure = progress && measureOf(progress);
  return (
    <div className="operation">
      <div className="operation-head">
        <strong>{operation}</strong>
        {measure && <span className="hint">{measure}</span>}
      </div>
      <ProgressBar progress={progress} label={operation} />
      {progress && <span className="hint">{progress.step}</span>}
    </div>
  );
}
