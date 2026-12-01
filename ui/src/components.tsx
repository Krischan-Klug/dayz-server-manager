import {
  cloneElement,
  isValidElement,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactElement,
  type ReactNode,
} from 'react';
import type { Status } from '../../src/shared/types';
import { HelpIcon, SaveIcon, type Icon } from './icons';

/** Status colours, defined once in the stylesheet as `.tone-*`. */
export type Tone = 'ok' | 'warn' | 'error' | 'info' | 'muted';

interface CardProps {
  title?: ReactNode;
  /** Shown small and muted in front of the title */
  icon?: Icon;
  actions?: ReactNode;
  className?: string;
  children?: ReactNode;
}

export function Card({ title, icon: Icon, actions, className = '', children }: CardProps) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && <CardHeader title={title} icon={Icon} actions={actions} />}
      {children}
    </section>
  );
}

export function CardHeader({ title, icon: Icon, actions }: Pick<CardProps, 'title' | 'icon' | 'actions'>) {
  return (
    <header className="card-header">
      <h2>
        {Icon && <Icon />}
        {title}
      </h2>
      {actions && <div className="row">{actions}</div>}
    </header>
  );
}

interface SettingsFormProps {
  title: ReactNode;
  icon?: Icon;
  /** Save is enabled only when something changed */
  dirty: boolean;
  pending: boolean;
  onSave: () => void;
  className?: string;
  children: ReactNode;
}

/** A card of settings with its own Save in the header; Enter in a field saves too. */
export function SettingsForm({ title, icon, dirty, pending, onSave, className = '', children }: SettingsFormProps) {
  return (
    <form
      className={`card ${className}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (dirty && !pending) onSave();
      }}
    >
      <CardHeader
        title={title}
        icon={icon}
        actions={
          <Button type="submit" variant="primary" icon={SaveIcon} disabled={!dirty || pending}>
            Save
          </Button>
        }
      />
      {children}
    </form>
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  /** `ghost` for quiet row actions, `ghost-danger` for quiet destructive ones */
  variant?: 'primary' | 'danger' | 'ghost' | 'ghost-danger';
  icon?: Icon;
};

export function Button({ variant, icon: Icon, className = '', children, ...props }: ButtonProps) {
  return (
    <button type="button" className={`button ${variant?.replace('-', ' ') ?? ''} ${className}`} {...props}>
      {Icon && <Icon />}
      {children}
    </button>
  );
}

type IconButtonProps = Omit<ButtonProps, 'children' | 'className' | 'title' | 'variant'> & { icon: Icon; label: string };

/** A button that shows only its icon; the label is its accessible name and tooltip. */
export function IconButton({ label, ...props }: IconButtonProps) {
  return <Button variant="ghost" className="icon-only" aria-label={label} title={label} {...props} />;
}

/** A small "?" next to a label that shows a short explanation on hover, focus or click. */
export function Help({ children }: { children: ReactNode }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const popover = useRef<HTMLSpanElement>(null);

  // Keeps the popover inside the viewport.
  useLayoutEffect(() => {
    const element = popover.current;
    if (!open || !element) return;
    element.style.translate = '';
    const overflow = element.getBoundingClientRect().right - (window.innerWidth - 16);
    if (overflow > 0) element.style.translate = `-${overflow}px`;
  }, [open]);

  return (
    <span
      className="help"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && setOpen(false)}
      onKeyDown={(event) => event.key === 'Escape' && setOpen(false)}
    >
      <button
        type="button"
        className="help-button"
        aria-label="Help"
        aria-expanded={open}
        aria-describedby={id}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
      >
        <HelpIcon />
      </button>
      <span ref={popover} id={id} className="help-popover" hidden={!open}>
        {children}
      </span>
    </span>
  );
}

interface FieldProps {
  label: string;
  help?: ReactNode;
  /** A problem with the value, shown below the field */
  error?: string | false;
  /** One input, select or textarea */
  children: ReactNode;
}

/** A label above its control, with optional help and an error line. */
export function Field({ label, help, error, children }: FieldProps) {
  const generated = useId();
  const control = isValidElement<{ id?: string }>(children) ? (children as ReactElement<{ id?: string }>) : null;
  const id = control?.props.id ?? generated;

  return (
    <div className="field">
      <span className="field-label">
        <label htmlFor={id}>{label}</label>
        {help && <Help>{help}</Help>}
      </span>
      {control ? cloneElement(control, { id }) : children}
      {error && <span className="field-error">{error}</span>}
    </div>
  );
}

/** A checkbox with its label to the right. */
export function Check({
  label,
  checked,
  disabled,
  indeterminate = false,
  onChange,
}: {
  label: ReactNode;
  checked: boolean;
  disabled?: boolean;
  /** Shown as partly checked, for a group of which some are checked */
  indeterminate?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="check">
      <input
        type="checkbox"
        ref={(input) => {
          if (input) input.indeterminate = indeterminate;
        }}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      {label}
    </label>
  );
}

export function Banner({ kind, children }: { kind: 'error' | 'warn' | 'info'; children: ReactNode }) {
  return (
    <div className={`banner ${kind}`} role={kind === 'error' ? 'alert' : undefined}>
      {children}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

export function Loading() {
  return (
    <p className="empty" aria-busy="true">
      Loading …
    </p>
  );
}

/** A small label with a coloured dot. */
export function Badge({ tone, title, children }: { tone: Tone; title?: string; children: ReactNode }) {
  return (
    <span className={`badge tone-${tone}`} title={title}>
      <span className="dot" />
      {children}
    </span>
  );
}

// --- Server status ---------------------------------------------------------

interface StatusView {
  tone: Tone;
  label: string;
  detail: string | null;
  busy: boolean;
}

const BUSY_LABELS = { starting: 'Starting', stopping: 'Stopping', updating: 'Updating' } as const;

function viewOf(status: Status | undefined): StatusView {
  if (!status) return { tone: 'muted', label: 'Connecting', detail: null, busy: false };
  if (!status.runnerConnected) return { tone: 'error', label: 'Unreachable', detail: 'The server container does not answer', busy: false };
  switch (status.state) {
    case 'running':
      return { tone: 'ok', label: 'Running', detail: status.rconConnected ? null : 'RCon not connected', busy: false };
    case 'starting':
    case 'stopping':
    case 'updating':
      return { tone: 'warn', label: BUSY_LABELS[status.state], detail: status.activity, busy: true };
    case 'stopped':
      if (status.lastError) return { tone: 'error', label: 'Failed', detail: status.lastError, busy: false };
      if (status.busy) return { tone: 'warn', label: 'Busy', detail: status.activity, busy: true };
      return { tone: 'muted', label: status.installed ? 'Stopped' : 'Not installed', detail: null, busy: false };
  }
}

/** The server state as a coloured dot, a label and an optional second line. */
export function ServerStatus({ status }: { status: Status | undefined }) {
  const { tone, label, detail, busy } = viewOf(status);
  return (
    <div className={`server-status tone-${tone} ${busy ? 'busy' : ''}`} role="status">
      <span className="dot" />
      <span className="server-status-text">
        <strong>{label}</strong>
        {detail && (
          <span className="server-status-detail" title={detail}>
            {detail}
          </span>
        )}
      </span>
    </div>
  );
}

// --- Formatting ------------------------------------------------------------

export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export function formatDuration(from: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - new Date(from).getTime()) / 60_000));
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

/** Time left until `to`, to the second below an hour. */
export function formatCountdown(to: string, now: number): string {
  const seconds = Math.max(0, Math.round((new Date(to).getTime() - now) / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return `${hours} h ${String(minutes).padStart(2, '0')} min`;
  return `${minutes}:${String(seconds % 60).padStart(2, '0')} min`;
}

const formatTime = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

export const formatDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });

export const formatDateTime = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** The time alone today, else date and time. */
export const formatWhen = (iso: string) =>
  new Date(iso).toDateString() === new Date().toDateString() ? formatTime(iso) : formatDateTime(iso);

export const formatCount = (value: number) => value.toLocaleString();
