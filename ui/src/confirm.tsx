import { createContext, useCallback, useContext, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Button, Field } from './components';
import { hasUnsaved } from './navigation';

export interface ConfirmRequest {
  title: string;
  message?: ReactNode;
  /** Label of the confirming button */
  action: string;
  danger?: boolean;
}

export interface PromptRequest extends ConfirmRequest {
  /** Label of the text field */
  label: string;
  help?: ReactNode;
  initial?: string;
  placeholder?: string;
  /** The field must not be empty */
  required?: boolean;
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

/**
 * A native modal dialog: the page behind it is inert, Escape or a click outside closes it, focus
 * returns afterwards. The element marked `data-autofocus` gets the focus.
 */
export function Dialog({ title, wide, onClose, children }: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();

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
      onClick={(event) => event.target === dialog.current && onClose()}
    >
      <h2 id={titleId}>{title}</h2>
      {children}
    </dialog>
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

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!empty) onClose(text.trim());
  };

  return (
    <Dialog title={request.title} onClose={() => onClose(null)}>
      {request.message && <div className="dialog-message">{request.message}</div>}
      <form className="stack" onSubmit={submit}>
        <Field label={request.label} help={request.help}>
          <input data-autofocus autoComplete="off" placeholder={request.placeholder} value={text} onChange={(event) => setText(event.target.value)} />
        </Field>
        <div className="row right">
          <Button onClick={() => onClose(null)}>Cancel</Button>
          <Button type="submit" variant={request.danger ? 'danger' : 'primary'} disabled={empty}>
            {request.action}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
