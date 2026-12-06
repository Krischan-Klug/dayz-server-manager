// Modal dialogs: the one dialog element, its form and compare variants, and confirm and prompt.
import { createContext, useCallback, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Banner, Button, Field } from './components';
import { hasUnsaved } from './navigation';

interface ConfirmRequest {
  title: string;
  message?: ReactNode;
  /** Label of the confirming button */
  action: string;
  danger?: boolean;
}

interface PromptRequest extends ConfirmRequest {
  /** Label of the text field */
  label: string;
  help?: ReactNode;
  initial?: string;
  placeholder?: string;
  /** The field must not be empty */
  required?: boolean;
  /** The most characters the field takes */
  maxLength?: number;
  /** What is wrong with the trimmed text, shown at the field; the action waits for it */
  problem?: (text: string) => string | undefined;
}

type Confirm = (request: ConfirmRequest) => Promise<boolean>;
/** Resolves the entered text, or null when cancelled. */
type Prompt = (request: PromptRequest) => Promise<string | null>;

type Pending =
  | { kind: 'confirm'; request: ConfirmRequest; resolve: (answer: boolean) => void }
  | { kind: 'prompt'; request: PromptRequest; resolve: (answer: string | null) => void };

const ConfirmContext = createContext<{ confirm: Confirm; prompt: Prompt }>({ confirm: async () => false, prompt: async () => null });

/** Asks the user to confirm in a modal dialog; resolves false when cancelled. */
export const useConfirm = () => useContext(ConfirmContext).confirm;
/** Asks for one line of text in a modal dialog. */
export const usePrompt = () => useContext(ConfirmContext).prompt;

/** Asks before unsaved changes are dropped; true when there are none or the user discards them. */
export function useConfirmDiscard(): () => Promise<boolean> {
  const confirm = useConfirm();
  return useCallback(async () => !hasUnsaved() || confirm({ title: 'Discard unsaved changes?', action: 'Discard', danger: true }), [confirm]);
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Pending>();

  /** A new question cancels the one still open. */
  const open = useCallback((next: Pending) => {
    setPending((previous) => {
      if (previous?.kind === 'confirm') previous.resolve(false);
      if (previous?.kind === 'prompt') previous.resolve(null);
      return next;
    });
  }, []);

  const [value] = useState(() => ({
    confirm: (request: ConfirmRequest) => new Promise<boolean>((resolve) => open({ kind: 'confirm', request, resolve })),
    prompt: (request: PromptRequest) => new Promise<string | null>((resolve) => open({ kind: 'prompt', request, resolve })),
  }));

  const close = () => setPending(undefined);

  return (
    <ConfirmContext.Provider value={value}>
      {children}
      {pending?.kind === 'confirm' && (
        <ConfirmDialog
          request={pending.request}
          onClose={(answer) => {
            pending.resolve(answer);
            close();
          }}
        />
      )}
      {pending?.kind === 'prompt' && (
        <PromptDialog
          request={pending.request}
          onClose={(answer) => {
            pending.resolve(answer);
            close();
          }}
        />
      )}
    </ConfirmContext.Provider>
  );
}

interface DialogProps {
  title: ReactNode;
  /** Room for side-by-side content */
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
}

/** Whether a pointer event lies outside the dialog's box, on its backdrop. */
const outside = (dialog: HTMLDialogElement, event: { clientX: number; clientY: number }) => {
  const box = dialog.getBoundingClientRect();
  return event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom;
};

/**
 * A native modal dialog: the page behind it is inert, Escape or a click outside closes it, focus
 * returns afterwards. The element marked `data-autofocus` gets the focus.
 */
export function Dialog({ title, wide, onClose, children }: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  /** The press of the current click began on the backdrop, not inside the dialog */
  const pressedOutside = useRef(false);

  useLayoutEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    dialog.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    return () => opener?.focus();
  }, []);

  return (
    <dialog
      ref={dialog}
      className={`dialog ${wide ? 'wide' : ''}`}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      // A click in the dialog's padding also targets the dialog itself, and a text selection that
      // ends outside reports a click there: only a press and release both on the backdrop close it.
      onPointerDown={(event) => {
        pressedOutside.current = event.target === dialog.current && outside(dialog.current, event);
      }}
      onClick={(event) => {
        if (pressedOutside.current && event.target === dialog.current && outside(dialog.current, event)) onClose();
        pressedOutside.current = false;
      }}
    >
      <h2 id={titleId}>{title}</h2>
      {children}
    </dialog>
  );
}

interface FormDialogProps {
  title: ReactNode;
  /** Shown above the fields */
  message?: ReactNode;
  /** Label of the submit button */
  action: string;
  danger?: boolean;
  /** The fields are complete; until then submitting does nothing */
  valid: boolean;
  /** The submit runs; the button waits for it */
  pending?: boolean;
  /** Why the last submit failed, shown below the fields: a toast would be behind the modal dialog */
  error?: string;
  onSubmit: () => void;
  onClose: () => void;
  /** The fields; the one marked `data-autofocus` gets the focus */
  children: ReactNode;
}

/** A dialog that asks for a few fields: Cancel, and the submit button that Enter presses too. */
export function FormDialog({ title, message, action, danger = false, valid, pending = false, error, onSubmit, onClose, children }: FormDialogProps) {
  return (
    <Dialog title={title} onClose={onClose}>
      {message && <div className="dialog-message">{message}</div>}
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid && !pending) onSubmit();
        }}
      >
        {children}
        {error && <Banner kind="error">{error}</Banner>}
        <div className="row right">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant={danger ? 'danger' : 'primary'} disabled={!valid || pending}>
            {action}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

interface CompareDialogProps {
  path: string;
  /** What the left and the right side are, e.g. "On disk" and "Yours" */
  labels: [string, string];
  onClose: () => void;
  /** The `CompareView`, or its loading state */
  children: ReactNode;
}

/** Two versions of a file side by side in a wide dialog. */
export function CompareDialog({ path, labels, onClose, children }: CompareDialogProps) {
  return (
    <Dialog title={<span className="mono">{path}</span>} wide onClose={onClose}>
      <div className="compare-labels">
        <span>{labels[0]}</span>
        <span>{labels[1]}</span>
      </div>
      {children}
      <div className="row right">
        <Button data-autofocus onClick={onClose}>
          Close
        </Button>
      </div>
    </Dialog>
  );
}

function ConfirmDialog({ request, onClose }: { request: ConfirmRequest; onClose: (answer: boolean) => void }) {
  return (
    <Dialog title={request.title} onClose={() => onClose(false)}>
      {request.message && <div className="dialog-message">{request.message}</div>}
      <div className="row right">
        {/* The safe choice has the focus. */}
        <Button data-autofocus onClick={() => onClose(false)}>
          Cancel
        </Button>
        <Button variant={request.danger ? 'danger' : 'primary'} onClick={() => onClose(true)}>
          {request.action}
        </Button>
      </div>
    </Dialog>
  );
}

function PromptDialog({ request, onClose }: { request: PromptRequest; onClose: (answer: string | null) => void }) {
  const [text, setText] = useState(request.initial ?? '');
  const empty = request.required === true && text.trim() === '';
  const problem = request.problem?.(text.trim());

  return (
    <FormDialog
      title={request.title}
      message={request.message}
      action={request.action}
      danger={request.danger}
      valid={!empty && problem === undefined}
      onSubmit={() => onClose(text.trim())}
      onClose={() => onClose(null)}
    >
      <Field label={request.label} help={request.help} error={problem}>
        <input data-autofocus autoComplete="off" placeholder={request.placeholder} maxLength={request.maxLength} value={text} onChange={(event) => setText(event.target.value)} />
      </Field>
    </FormDialog>
  );
}
