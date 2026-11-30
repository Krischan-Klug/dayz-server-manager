import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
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

/** A native modal dialog: the page behind it is inert, Escape cancels, focus returns afterwards. */
function ConfirmDialog({ request, onClose }: { request: ConfirmRequest; onClose: (answer: boolean) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    // The safe choice has the focus.
    cancel.current?.focus();
    return () => opener?.focus();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="dialog"
      aria-labelledby="confirm-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose(false);
      }}
      onClick={(event) => event.target === dialog.current && onClose(false)}
    >
      <h2 id="confirm-title">{request.title}</h2>
      {request.message && <div className="dialog-message">{request.message}</div>}
      <div className="row right">
        <Button ref={cancel} onClick={() => onClose(false)}>
          Cancel
        </Button>
        <Button variant={request.danger ? 'danger' : 'primary'} onClick={() => onClose(true)}>
          {request.action}
        </Button>
      </div>
    </dialog>
  );
}
