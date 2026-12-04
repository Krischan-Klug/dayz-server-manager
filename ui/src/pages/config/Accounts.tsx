import { useState, type ReactNode } from 'react';
import type { Accounts as AccountsSummary, AccountsUpdate } from '../../../../src/shared/types';
import { api, needsGuardCode } from '../../api';
import { useAction, useLoad } from '../../async';
import { Badge, Banner, Button, Card, Field, Help, Loaded } from '../../components';
import { FormDialog, useConfirm } from '../../dialog';
import { ExternalIcon, KeyIcon } from '../../icons';

/** What the Steam account needs; shown wherever it is entered. */
export function SteamAccountHelp() {
  return (
    <ul className="hints">
      <li>The account name, not the e-mail address.</li>
      <li>The account must own DayZ, or mods cannot be downloaded.</li>
      <li>With Steam Guard on, the check asks for a code once: from the e-mail Steam sends, or from your authenticator app. A separate account for the server works well.</li>
    </ul>
  );
}

/** What the Steam Web API key is for and how to get one; shown wherever it is entered. */
export function ApiKeyHelp() {
  return (
    <ul className="hints">
      <li>Enables the Workshop search and adds the mods a mod requires.</li>
      <li>
        Get one at{' '}
        <a className="link" href="https://steamcommunity.com/dev/apikey" target="_blank" rel="noreferrer">
          steamcommunity.com/dev/apikey
          <ExternalIcon />
        </a>
        ; any domain name works, e.g. <code>localhost</code>.
      </li>
      <li>The Steam account must not be limited (at least 5 USD spent in the store).</li>
    </ul>
  );
}

/** What an account is edited as: the Steam account in its own dialog, the two secrets in a shared one. */
type Editing = 'steam' | 'apiKey' | 'adminPassword';

const ADMIN_PASSWORD_HELP = (
  <>
    Type <code>#login</code> and this password in the game chat to get admin rights.
  </>
);

/** The accounts the manager uses: one row each, changed in a dialog. Secrets are write-only, shown as set or not set. */
export function Accounts() {
  const accounts = useLoad(api.accounts);
  const { setData } = accounts;
  const [editing, setEditing] = useState<Editing>();
  const { run, pending } = useAction();
  const confirm = useConfirm();
  const close = () => setEditing(undefined);

  const remove = async (update: AccountsUpdate, title: string, message: string, success: string) => {
    if (await confirm({ title, message, action: 'Remove', danger: true })) await run(async () => setData(await api.updateAccounts(update)), success);
  };

  return (
    <Card
      title={
        <>
          Accounts
          <Help topic="Accounts">What the manager signs in with. A saved password or key is never shown again, only whether it is set.</Help>
        </>
      }
      icon={KeyIcon}
    >
      <Loaded state={accounts}>
        {(data) => (
          <>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Account</th>
                    <th>Status</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  <AccountRow
                    name="Steam account"
                    purpose="Downloads the game and the mods"
                    set={data.steamPassword}
                    value={data.steamUsername}
                    disabled={pending}
                    onEdit={() => setEditing('steam')}
                  />
                  <AccountRow
                    name="Steam Web API key"
                    purpose="Workshop search and the mods a mod requires"
                    set={data.steamApiKey}
                    disabled={pending}
                    onEdit={() => setEditing('apiKey')}
                    onRemove={() => void remove({ steamApiKey: '' }, 'Remove the Steam Web API key?', 'The Workshop search stops working.', 'Steam Web API key removed')}
                  />
                  <AccountRow
                    name="In-game admin password"
                    purpose="Admin rights in the game chat"
                    set={data.adminPassword}
                    disabled={pending}
                    onEdit={() => setEditing('adminPassword')}
                    onRemove={() => void remove({ adminPassword: '' }, 'Remove the admin password?', 'Nobody can log in as admin in game.', 'Admin password removed')}
                  />
                </tbody>
                </table>
            </div>
            {editing === 'steam' && <SteamAccountDialog accounts={data} onSaved={setData} onClose={close} />}
            {editing === 'apiKey' && (
              <SecretDialog
                title="Steam Web API key"
                help={<ApiKeyHelp />}
                label={data.steamApiKey ? 'New key' : 'Key'}
                update={(key) => ({ steamApiKey: key.trim() })}
                saved="Steam Web API key saved"
                onSaved={setData}
                onClose={close}
              />
            )}
            {editing === 'adminPassword' && (
              <SecretDialog
                title="In-game admin password"
                help={ADMIN_PASSWORD_HELP}
                label={data.adminPassword ? 'New password' : 'Password'}
                password
                update={(adminPassword) => ({ adminPassword })}
                saved="Admin password saved"
                onSaved={setData}
                onClose={close}
              />
            )}
          </>
        )}
      </Loaded>
    </Card>
  );
}

interface AccountRowProps {
  name: string;
  /** What the manager needs it for, below the name */
  purpose: string;
  set: boolean;
  /** What may be shown of it: the name of the Steam account */
  value?: string;
  disabled: boolean;
  onEdit: () => void;
  /** For an account the manager works without */
  onRemove?: () => void;
}

function AccountRow({ name, purpose, set, value, disabled, onEdit, onRemove }: AccountRowProps) {
  return (
    <tr>
      <td>
        <span className="row-title">
          {name}
          <span className="hint">{purpose}</span>
        </span>
      </td>
      <td>
        <span className="row">
          <Badge tone={set ? 'ok' : 'muted'}>{set ? 'Set' : 'Not set'}</Badge>
          {value && <span className="hint mono">{value}</span>}
        </span>
      </td>
      <td className="actions">
        <Button variant="ghost" disabled={disabled} onClick={onEdit}>
          {set ? 'Change' : 'Set'}
        </Button>
        {set && onRemove && (
          <Button variant="ghost-danger" disabled={disabled} onClick={onRemove}>
            Remove
          </Button>
        )}
      </td>
    </tr>
  );
}

interface DialogProps {
  /** Takes what the save answered */
  onSaved: (accounts: AccountsSummary) => void;
  onClose: () => void;
}

/** Saves a change to the accounts and closes the dialog; a failure stays visible in it. */
function useSave({ onSaved, onClose, onFailure }: DialogProps & { onFailure?: (error: unknown) => void }) {
  const { run, pending, error } = useAction({ inline: true });
  const save = async (update: AccountsUpdate, success: string) => {
    const saved = await run(async () => {
      try {
        onSaved(await api.updateAccounts(update));
      } catch (failure) {
        onFailure?.(failure);
        throw failure;
      }
    }, success);
    if (saved) onClose();
  };
  return { save, pending, error };
}

/**
 * Name and password of the Steam account; Steam checks them before they are saved, and its answer to a failed check is shown.
 * An account with Steam Guard on makes the check fail once; its code field then appears, and the next try sends the code.
 */
function SteamAccountDialog({ accounts, onSaved, onClose }: DialogProps & { accounts: AccountsSummary }) {
  const [username, setUsername] = useState(accounts.steamUsername);
  const [password, setPassword] = useState('');
  const [guardCode, setGuardCode] = useState('');
  const [askGuard, setAskGuard] = useState(false);
  const { save, pending, error } = useSave({
    onSaved,
    onClose,
    onFailure: (failure) => {
      if (needsGuardCode(failure)) setAskGuard(true);
    },
  });
  const name = username.trim();
  const guard = guardCode.trim();

  return (
    <FormDialog
      title="Steam account"
      message={<SteamAccountHelp />}
      action={pending ? 'Checking with Steam …' : 'Save'}
      valid={name !== '' && password !== '' && (!askGuard || guard !== '')}
      pending={pending}
      onSubmit={() => void save({ steam: { username: name, password, ...(askGuard && { guardCode: guard }) } }, 'Steam account saved')}
      onClose={onClose}
    >
      <Field label="Account name">
        <input data-autofocus autoComplete="off" value={username} onChange={(event) => setUsername(event.target.value)} />
      </Field>
      <Field label="Password">
        <input type="password" autoComplete="off" value={password} onChange={(event) => setPassword(event.target.value)} />
      </Field>
      {askGuard && (
        <Field label="Steam Guard code" help="From the e-mail Steam just sent, or from your authenticator app.">
          <input data-autofocus className="mono" autoComplete="one-time-code" value={guardCode} onChange={(event) => setGuardCode(event.target.value)} />
        </Field>
      )}
      {error && <Banner kind="error">{error}</Banner>}
    </FormDialog>
  );
}

interface SecretDialogProps extends DialogProps {
  title: string;
  help: ReactNode;
  label: string;
  /** Typed hidden */
  password?: boolean;
  /** The change that saves the typed value */
  update: (value: string) => AccountsUpdate;
  /** The toast after saving */
  saved: string;
}

/** One secret, typed anew: what is saved is never shown. */
function SecretDialog({ title, help, label, password = false, update, saved, onSaved, onClose }: SecretDialogProps) {
  const [value, setValue] = useState('');
  const { save, pending, error } = useSave({ onSaved, onClose });

  return (
    <FormDialog title={title} message={help} action="Save" valid={value.trim() !== ''} pending={pending} onSubmit={() => void save(update(value), saved)} onClose={onClose}>
      <Field label={label}>
        <input
          data-autofocus
          type={password ? 'password' : 'text'}
          className={password ? undefined : 'mono'}
          autoComplete="off"
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      </Field>
      {error && <Banner kind="error">{error}</Banner>}
    </FormDialog>
  );
}
