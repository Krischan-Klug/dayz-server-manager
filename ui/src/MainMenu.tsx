import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { classes, IconButton } from './components';
import { CloseIcon, MenuIcon } from './icons';
import { viewOf } from './ServerStatus';
import { useReachable, useStatus } from './status';

interface MenuButtonProps {
  open: boolean;
  onOpen: () => void;
}

/**
 * Opens the menu of a narrow window, and shows the server at a glance, as its controls are in the
 * menu: while an operation runs it turns in the colour of the state, and any other state that is
 * not "running" marks the button with a dot.
 */
export function MenuButton({ open, onOpen }: MenuButtonProps) {
  const status = useStatus();
  const reachable = useReachable();
  const { tone, label, busy } = viewOf(status, reachable);
  const calm = tone === 'ok';

  return (
    <button
      type="button"
      className={classes('menu-button', `tone-${tone}`)}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={calm ? 'Menu' : `Menu (${label})`}
      onClick={onOpen}
    >
      {busy ? <span className="spinner" /> : <MenuIcon />}
      {!busy && !calm && <span className="dot" />}
    </button>
  );
}

interface DrawerProps {
  open: boolean;
  onClose: () => void;
  /** The content of the sidebar */
  children: ReactNode;
}

/**
 * The sidebar of a narrow window: a panel over the page's right side, where its button is. A native modal dialog, so the
 * page behind is inert, Escape or a tap beside it closes it, and focus returns to the button. Its
 * content stays mounted while closed, so a dialog opened from it outlives nothing.
 */
export function Drawer({ open, onClose, children }: DrawerProps) {
  const dialog = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element || element.open === open) return;
    if (open) element.showModal();
    else element.close();
  }, [open]);

  return (
    <dialog
      ref={dialog}
      className="drawer"
      aria-label="Menu"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      // The panel fills the dialog's box: only a tap on the backdrop targets the dialog itself.
      onClick={(event) => event.target === dialog.current && onClose()}
    >
      <div className="sidebar">
        <div className="drawer-close">
          <IconButton icon={CloseIcon} label="Close the menu" onClick={onClose} />
        </div>
        {children}
      </div>
    </dialog>
  );
}
