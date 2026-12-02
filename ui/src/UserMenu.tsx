import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { MIN_PASSWORD_LENGTH } from '../../src/shared/roles';
import { api } from './api';
import { useAction } from './async';
import { Button, Field, RoleBadge } from './components';
import { Dialog, useConfirm, useConfirmDiscard } from './confirm';
import { PersonIcon } from './icons';
import { useUser } from './session';

interface UserMenuProps {
  /** Signs this browser out, asking first about unsaved changes */
  onSignOut: () => void;
  /** This browser's session has ended */
  onSignedOut: () => void;
}

/** The signed-in user at the foot of the sidebar, with a menu for the own password and the sessions. */
export function UserMenu({ onSignOut, onSignedOut }: UserMenuProps) {
  const user = useUser();
  const [open, setOpen] = useState(false);
  const [changing, setChanging] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const confirm = useConfirm();
  const confirmDiscard = useConfirmDiscard();
  const { run } = useAction();

  // A click elsewhere and Escape close the menu.
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => !menu.current?.contains(event.target as Node) && setOpen(false);
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const signOutEverywhere = async () => {
    const confirmed = await confirm({
      title: 'Sign out everywhere?',
      message: 'Every browser you are signed in with is signed out, this one too.',
      action: 'Sign out everywhere',
      danger: true,
    });
    if (confirmed && (await confirmDiscard()) && (await run(api.logoutEverywhere))) onSignedOut();
  };

  const choose = (action: () => void) => () => {
    setOpen(false);
    action();
  };

  return (
    <div className="user-menu" ref={menu}>
      {/* A disclosure of plain buttons: Tab moves through them, as no arrow keys are handled. */}
      <button type="button" className="user-button" aria-expanded={open} aria-controls={menuId} onClick={() => setOpen(!open)}>
        <PersonIcon />
        <span className="user-name ellipsis">{user.name}</span>
        <RoleBadge role={user.role} />
      </button>
      <div id={menuId} className="menu" hidden={!open}>
        {!user.builtIn && (
          <button type="button" onClick={choose(() => setChanging(true))}>
            Change password
          </button>
        )}
        <button type="button" onClick={choose(() => void signOutEverywhere())}>
          Sign out everywhere
        </button>
        <button type="button" onClick={choose(onSignOut)}>
          Sign out
        </button>
      </div>
      {changing && <ChangePassword onClose={() => setChanging(false)} />}
    </div>
  );
}

/** The own password; the other browsers are signed out, this one stays signed in. */
function ChangePassword({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const { run, pending } = useAction();
  const valid = current !== '' && next.length >= MIN_PASSWORD_LENGTH && next === repeat;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (valid && (await run(() => api.changePassword({ current, next }), 'Password changed. Your other browsers are signed out.'))) onClose();
  };

  return (
    <Dialog title="Change password" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <Field label="Current password">
          <input type="password" data-autofocus autoComplete="current-password" value={current} onChange={(event) => setCurrent(event.target.value)} />
        </Field>
        <Field label="New password" help={`At least ${MIN_PASSWORD_LENGTH} characters.`}>
          <input type="password" autoComplete="new-password" value={next} onChange={(event) => setNext(event.target.value)} />
        </Field>
        <Field label="New password again" error={repeat !== '' && repeat !== next && 'The passwords do not match.'}>
          <input type="password" autoComplete="new-password" value={repeat} onChange={(event) => setRepeat(event.target.value)} />
        </Field>
        <div className="row right">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!valid || pending}>
            Change password
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
