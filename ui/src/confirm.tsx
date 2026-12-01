import { createContext, useCallback, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from './components';

export interface ConfirmRequest {
  title: string;
  message?: ReactNode;
  /** Label of the confirming button */
  action: string;
  danger?: boolean;
}

type Confirm = (request: ConfirmRequest) => Promise<boolean>;

const ConfirmContext = createContext<Confirm>(async () => false);

/** Asks the user to confirm in a modal dialog; resolves false when cancelled. */
export const useConfirm = () => useContext(ConfirmContext);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<ConfirmRequest & { resolve: (answer: boolean) => void }>();

  const confirm = useCallback<Confirm>(
    (request) =>
      new Promise((resolve) =>
        setPending((previous) => {
          previous?.resolve(false);
          return { ...request, resolve };
        }),
      ),
    [],
  );

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {pending && (
        <ConfirmDialog
          request={pending}
          onClose={(answer) => {
            pending.resolve(answer);
            setPending(undefined);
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
