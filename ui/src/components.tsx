import {
  cloneElement,
  Component,
  isValidElement,
  lazy,
  Suspense,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type ButtonHTMLAttributes,
  type ComponentProps,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { MODULES, type ModuleId } from '../../src/shared/modules';
import { ROLE_LABELS, type Role } from '../../src/shared/roles';
import { fractionOf } from '../../src/shared/progress';
import type { Progress } from '../../src/shared/types';
import type { Load } from './async';
import { ChevronDownIcon, HelpIcon, RefreshIcon, UploadIcon, type Icon } from './icons';

/** Status colours, defined once in the stylesheet as `.tone-*`. */
export type Tone = 'ok' | 'warn' | 'error' | 'info' | 'muted';

interface CardProps {
  title?: ReactNode;
  /** Shown small and muted in front of the title */
  icon?: Icon;
  actions?: ReactNode;
  /** Toned down, for a feature that still needs setting up */
  muted?: boolean;
  className?: string;
  children?: ReactNode;
}

export function Card({ title, icon: Icon, actions, muted = false, className, children }: CardProps) {
  return (
    <section className={classes('card', muted && 'muted', className)}>
      {(title || actions) && <CardHeader title={title} icon={Icon} actions={actions} />}
      {children}
    </section>
  );
}

/** The title row of a card, for a card that is not a `Card`, such as a form. */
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

/** A card in place of content that is still loading, or failed to load and can be tried again. */
export function LoadingCard({ error, onRetry }: { error?: string; onRetry: () => void }) {
  return <Card>{error ? <RetryBanner error={error} onRetry={onRetry} /> : <Loading />}</Card>;
}

/** A group of related fields or facts under a small heading. */
export function FormSection({ title, count, help, children }: { title: string; count?: number; help?: ReactNode; children: ReactNode }) {
  return (
    <section className="form-section">
      <h3 className="group-label">
        {title}
        {count !== undefined && <span className="count">{count}</span>}
        {help && <Help topic={title}>{help}</Help>}
      </h3>
      {children}
    </section>
  );
}

type Variant = 'primary' | 'danger' | 'ghost' | 'ghost-danger';

/** The class list of a button or a link that looks like one. */
const buttonClass = (variant: Variant | undefined, className: string | undefined) =>
  classes('button', variant?.replace('-', ' '), className);

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  /** `ghost` for quiet row actions, `ghost-danger` for quiet destructive ones */
  variant?: Variant;
  icon?: Icon;
};

export function Button({ variant, icon: Icon, className, children, ...props }: ButtonProps) {
  return (
    <button type="button" className={buttonClass(variant, className)} {...props}>
      {Icon && <Icon />}
      {children}
    </button>
  );
}

type ButtonLinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; variant?: Variant; icon?: Icon };

/** A link that looks like a button: to another page, or with `download` to a file the manager serves. */
export function ButtonLink({ variant, icon: Icon, className, children, ...props }: ButtonLinkProps) {
  return (
    <a className={buttonClass(variant, className)} {...props}>
      {Icon && <Icon />}
      {children}
    </a>
  );
}

type IconButtonProps = Omit<ButtonProps, 'children' | 'className' | 'title' | 'variant'> & { icon: Icon; label: string; variant?: 'ghost' | 'ghost-danger' };

/** A button that shows only its icon; the label is its accessible name and tooltip. */
export function IconButton({ label, variant = 'ghost', ...props }: IconButtonProps) {
  return <Button variant={variant} className="icon-only" aria-label={label} title={label} {...props} />;
}

/** An action of a `MenuButton`. */
export interface MenuItem {
  label: string;
  /** A line below the label: what the action does */
  hint?: string;
  disabled?: boolean;
  onSelect: () => void;
}

type MenuButtonProps = Omit<ButtonProps, 'onClick' | 'children'> & {
  /** The button's label; a chevron follows it */
  label: string;
  items: MenuItem[];
};

/**
 * A button that opens a short list of actions below it, as a popover: a click outside or Escape
 * closes it, the arrow keys move between the actions, and focus goes back to the button.
 */
export function MenuButton({ label, items, variant, icon: Icon, className, ...props }: MenuButtonProps) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const element = menu.current!;
    const toggled = (event: Event) => {
      const opened = (event as ToggleEvent).newState === 'open';
      setOpen(opened);
      if (!opened) {
        if (element.contains(document.activeElement)) button.current?.focus();
        return;
      }
      // Below the button, inside the viewport.
      const anchor = button.current!.getBoundingClientRect();
      element.style.top = `${anchor.bottom + 4}px`;
      element.style.left = `${Math.max(8, Math.min(anchor.left, window.innerWidth - element.offsetWidth - 8))}px`;
      element.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus();
    };
    element.addEventListener('toggle', toggled);
    return () => element.removeEventListener('toggle', toggled);
  }, []);

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const actions = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')];
    const at = actions.indexOf(document.activeElement as HTMLButtonElement);
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: actions.length - 1 }[event.key];
    if (next === undefined || actions.length === 0) return;
    event.preventDefault();
    actions[(next + actions.length) % actions.length]!.focus();
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className={buttonClass(variant, className)}
        popoverTarget={id}
        aria-haspopup="menu"
        aria-expanded={open}
        {...props}
      >
        {Icon && <Icon />}
        {label}
        <ChevronDownIcon />
      </button>
      <div ref={menu} id={id} popover="auto" role="menu" aria-label={label} className="action-menu" onKeyDown={move}>
        {items.map((item) => (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            className="action-menu-item"
            disabled={item.disabled}
            onClick={() => {
              menu.current!.hidePopover();
              item.onSelect();
            }}
          >
            <span>{item.label}</span>
            {item.hint && <span className="hint">{item.hint}</span>}
          </button>
        ))}
      </div>
    </>
  );
}

type UploadButtonProps = Omit<ButtonProps, 'onClick' | 'icon'> & {
  /** The file types the picker offers */
  accept: string;
  multiple?: boolean;
  /** The files picked; not called when the picker is cancelled */
  onFiles: (files: File[]) => void;
};

/** A button that opens the file picker. */
export function UploadButton({ accept, multiple = false, onFiles, ...props }: UploadButtonProps) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button icon={UploadIcon} {...props} onClick={() => input.current?.click()} />
      <input
        ref={input}
        type="file"
        accept={accept}
        multiple={multiple}
        hidden
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          // Cleared, so picking the same file again is a change too.
          event.target.value = '';
          if (files.length > 0) onFiles(files);
        }}
      />
    </>
  );
}

/** A small "?" that shows a short explanation on hover, focus or click; `topic` names it for screen readers. */
export function Help({ topic, children }: { topic: string; children: ReactNode }) {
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
        aria-label={`Help: ${topic}`}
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
  /** As wide as the value needs: `xs` numbers, `s` short words, `m` names, `l` long text. Full width without. */
  width?: 'xs' | 's' | 'm' | 'l';
  /** One input, select or textarea */
  children: ReactNode;
}

type ControlProps = { id?: string; 'aria-invalid'?: boolean; 'aria-describedby'?: string };

/** A label above its control, with optional help and an error line that the control is described by. */
export function Field({ label, help, error, width, children }: FieldProps) {
  const generated = useId();
  const control = isValidElement<ControlProps>(children) ? (children as ReactElement<ControlProps>) : null;
  const id = control?.props.id ?? generated;
  const errorId = `${id}-error`;

  return (
    <div className={classes('field', width && `w-${width}`)}>
      <span className="field-label">
        <label htmlFor={id}>{label}</label>
        {help && <Help topic={label}>{help}</Help>}
      </span>
      {control
        ? cloneElement(control, { id, 'aria-invalid': error ? true : undefined, 'aria-describedby': error ? errorId : undefined })
        : children}
      {error && (
        <span id={errorId} className="field-error">
          {error}
        </span>
      )}
    </div>
  );
}

/** Fields side by side, each as wide as its `width`, wrapping on narrow screens. */
export function Fields({ children }: { children: ReactNode }) {
  return <div className="fields">{children}</div>;
}

interface NumberInputProps {
  id?: string;
  'aria-describedby'?: string;
  /** As typed, so an empty or half-typed value stays in the field */
  value: string;
  onChange: (text: string) => void;
  min?: number;
  max?: number;
  /** Shown after the field, e.g. "min" */
  unit?: string;
  placeholder?: string;
  'aria-label'?: string;
  'aria-invalid'?: boolean;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
}

/**
 * A whole number with steppers and its unit. A value above `max` is taken as `max`; anything else
 * stays as typed and goes through `numberError` before saving.
 */
export function NumberInput({ unit, onChange, ...props }: NumberInputProps) {
  const { max } = props;
  return (
    <span className="number-input">
      <input
        type="number"
        inputMode="numeric"
        step={1}
        {...props}
        onChange={({ target: { value } }) => onChange(max !== undefined && Number(value) > max ? String(max) : value)}
      />
      {unit && <span className="unit">{unit}</span>}
    </span>
  );
}

/** The problem with a typed whole number, or undefined when it is fine. */
export function numberError(text: string, min: number, max?: number): string | undefined {
  if (text.trim() === '') return 'Required';
  const value = Number(text);
  if (!Number.isInteger(value)) return 'A whole number';
  if (value < min) return `At least ${min}`;
  if (max !== undefined && value > max) return `At most ${max}`;
  return undefined;
}

/** A switch for a setting that is on or off, with its label to the right. */
export function Toggle({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="toggle">
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <span className="switch" aria-hidden="true" />
      <span>{label}</span>
    </label>
  );
}

interface ChipProps {
  on: boolean;
  onClick: () => void;
  /** A class that sets `--tone`, e.g. `source-steam`: a dot in that colour goes in front of the label */
  swatch?: string;
  children: ReactNode;
}

/** A pill that is on or off, for filters and for picking values of a short list. */
export function Chip({ on, onClick, swatch, children }: ChipProps) {
  return (
    <button type="button" className={classes('chip', swatch ?? 'tone-muted', on && 'on')} aria-pressed={on} onClick={onClick}>
      {swatch && <span className="dot" />}
      {children}
    </button>
  );
}

/** A checkbox with its label to the right, for picking items of a list. */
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

export function Banner({ kind, children }: { kind: 'error' | 'warn'; children: ReactNode }) {
  return (
    <div className={`banner ${kind}`} role={kind === 'error' ? 'alert' : undefined}>
      {children}
    </div>
  );
}

/** An error next to the data already on screen, with a way to try again. */
export function RetryBanner({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <Banner kind="error">
      <div className="row">
        <span className="grow">{error}</span>
        <Button variant="ghost" icon={RefreshIcon} onClick={onRetry}>
          Retry
        </Button>
      </div>
    </Banner>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

interface LoadedProps<T> {
  /** What `useLoad` returns */
  state: Pick<Load<T>, 'data' | 'error' | 'reload'>;
  /** Shown instead of `children` for an empty list */
  empty?: ReactNode;
  /** A box around the content but not around its failure, such as a list that scrolls; it is there while loading too */
  className?: string;
  children: (data: T) => ReactNode;
}

/**
 * The one way to show what `useLoad` loads: its failure with a retry above it, a loading line
 * before the first answer, the empty state of a list, then the data.
 */
export function Loaded<T>({ state: { data, error, reload }, empty, className, children }: LoadedProps<T>) {
  let content: ReactNode;
  if (data === undefined) content = !error && <Loading />;
  else if (empty !== undefined && Array.isArray(data) && data.length === 0) content = <Empty>{empty}</Empty>;
  else content = children(data);
  return (
    <>
      {error && <RetryBanner error={error} onRetry={() => void reload()} />}
      {className ? <div className={className}>{content}</div> : content}
    </>
  );
}

/** In place of a page or section the user's role does not allow, reached by its address. */
export function NotAllowed() {
  return (
    <Card>
      <Empty>Not allowed</Empty>
    </Card>
  );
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

/** A user's role; colour stays for states. */
export function RoleBadge({ role }: { role: Role }) {
  return <Badge tone="muted">{ROLE_LABELS[role]}</Badge>;
}

/** Marks what a mod module adds, such as a card in its header, with the title of its mod. */
export function ModTag({ module }: { module: ModuleId }) {
  const { title } = MODULES[module];
  return (
    <span className="tag mod-tag" title={`Comes with the mod ${title}`}>
      {title}
    </span>
  );
}

// --- Failures ----------------------------------------------------------------

/** A script of the UI that is gone, as after a manager update while the page was open. */
const MISSING_CHUNK = /dynamically imported module|module script failed|error loading dynamically/i;

/** Shows a failure of its content instead of blanking the whole app. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const updated = MISSING_CHUNK.test(error.message);
    return (
      <Banner kind="error">
        <div className="row wrap">
          <div className="grow">
            <strong>{updated ? 'The manager was updated' : 'This part of the page failed'}</strong>
            <div className="hint">{updated ? 'Reload to get the new version.' : error.message}</div>
          </div>
          <Button icon={RefreshIcon} onClick={() => window.location.reload()}>
            Reload
          </Button>
        </div>
      </Banner>
    );
  }
}

// --- Code views, loaded on demand ---------------------------------------------

// CodeMirror is by far the largest part of the UI, so it loads only where a code view is shown.
const LazyCodeEditor = lazy(() => import('./CodeEditor'));
const LazyCompareView = lazy(() => import('./CompareView'));

/** Content that loads on demand, with its own loading and failure state. */
function Lazy({ children }: { children: ReactNode }) {
  return (
    <ErrorBoundary>
      <Suspense fallback={<Loading />}>{children}</Suspense>
    </ErrorBoundary>
  );
}

/** The code editor (see `CodeEditor.tsx`), loaded on first use. */
export function CodeEditor(props: ComponentProps<typeof LazyCodeEditor>) {
  return (
    <Lazy>
      <LazyCodeEditor {...props} />
    </Lazy>
  );
}

/** Two versions of a file side by side (see `CompareView.tsx`), loaded on first use. */
export function CompareView(props: ComponentProps<typeof LazyCompareView>) {
  return (
    <Lazy>
      <LazyCompareView {...props} />
    </Lazy>
  );
}

// --- Progress ----------------------------------------------------------------

/**
 * A thin bar for something that runs. It fills only as far as `progress` says; without a number it
 * moves without claiming one. Not a live region: its text changes with every poll.
 */
export function ProgressBar({ progress, label }: { progress: Progress | null; label: string }) {
  const fraction = progress && fractionOf(progress);
  const known = typeof fraction === 'number';
  return (
    <div
      className={classes('progress-bar', !known && 'indeterminate')}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={known ? Math.round(fraction * 100) : undefined}
      aria-valuetext={progress?.step}
    >
      <span style={known ? { width: `${fraction * 100}%` } : undefined} />
    </div>
  );
}

/** A class attribute from the names that are set. */
export function classes(...names: (string | false | null | undefined)[]): string {
  return names.filter(Boolean).join(' ');
}
