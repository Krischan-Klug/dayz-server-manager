import { useState, type FormEvent, type ReactNode } from 'react';
import type { Accounts as AccountsSummary, AccountsUpdate } from '../../../../src/shared/types';
import { api } from '../../api';
import { Badge, Banner, Button, Card, CardHeader, Field, Help, Loading, RetryBanner } from '../../components';
import { useConfirm } from '../../confirm';
import { messageOf, useLoad, useNotify } from '../../hooks';
import { ExternalIcon, KeyIcon, SaveIcon } from '../../icons';
import { useUnsaved } from '../../navigation';

/** What the Steam account needs; shown wherever it is entered. */
export function SteamAccountHelp() {
  return (
    <ul className="hints">
      <li>The account name, not the e-mail address.</li>
      <li>The account must own DayZ, or mods cannot be downloaded.</li>
      <li>Steam Guard must be off. A separate account for the server works well.</li>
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

/** Saves a change to the accounts; Steam's answer to a failed check stays visible in the form. */
function useSave(onSaved: (accounts: AccountsSummary) => void) {
  const notify = useNotify();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();

  const save = async (update: AccountsUpdate, success: string) => {
    setPending(true);
    setError(undefined);
    try {
      onSaved(await api.updateAccounts(update));
      notify(success);
      return true;
    } catch (cause) {
      setError(messageOf(cause));
      return false;
    } finally {
      setPending(false);
    }
  };

  return { save, pending, error };
}

/** The accounts the manager uses. Secrets are write-only, shown as set or not set. */
export function Accounts() {
  const { data, error, reload, setData } = useLoad(api.accounts);
  if (!data) {
    return <Card>{error ? <RetryBanner error={error} onRetry={() => void reload()} /> : <Loading />}</Card>;
  }

  return (
    <div className="account-grid">
      <SteamAccount accounts={data} onSaved={setData} />
      <ApiKey accounts={data} onSaved={setData} />
      <AdminPassword accounts={data} onSaved={setData} />
    </div>
  );
}

interface AccountProps {
  accounts: AccountsSummary;
  onSaved: (accounts: AccountsSummary) => void;
}

interface AccountFormProps {
  title: string;
  help: ReactNode;
  set: boolean;
  error?: string;
  /** Something is typed that is not saved yet */
  dirty: boolean;
  pending: boolean;
  /** The Save button is enabled only when there is something to save */
  canSave: boolean;
  /** The Save button's label while saving */
  saveLabel: string;
  /** A destructive action, kept apart at the foot */
  remove?: { label: string; onClick: () => void };
  onSubmit: () => void;
  children: ReactNode;
}

function AccountForm({ title, help, set, error, dirty, pending, canSave, saveLabel, remove, onSubmit, children }: AccountFormProps) {
  useUnsaved(dirty);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (canSave) onSubmit();
  };

  return (
    <form className="card" onSubmit={submit}>
      <CardHeader
        icon={KeyIcon}
        title={
          <>
            {title}
            <Help>{help}</Help>
            <Badge tone={set ? 'ok' : 'muted'}>{set ? 'Set' : 'Not set'}</Badge>
          </>
        }
        actions={
          <Button type="submit" variant="primary" icon={SaveIcon} disabled={!canSave || pending}>
            {pending ? saveLabel : 'Save'}
          </Button>
        }
      />
      <fieldset className="plain" disabled={pending}>
        {children}
      </fieldset>
      {error && <Banner kind="error">{error}</Banner>}
      {remove && (
        <div className="row card-foot">
          <Button variant="ghost-danger" disabled={pending} onClick={remove.onClick}>
            {remove.label}
          </Button>
        </div>
      )}
    </form>
  );
}

function SteamAccount({ accounts, onSaved }: AccountProps) {
  const [username, setUsername] = useState(accounts.steamUsername);
  const [password, setPassword] = useState('');
  const { save, pending, error } = useSave(onSaved);

  const submit = async () => {
    if (await save({ steam: { username: username.trim(), password } }, 'Steam account saved')) setPassword('');
  };

  return (
    <AccountForm
      title="Steam account"
      help={<SteamAccountHelp />}
      set={accounts.steamPassword}
      error={error}
      dirty={username.trim() !== accounts.steamUsername || password !== ''}
      pending={pending}
      canSave={username.trim() !== '' && password !== ''}
      saveLabel="Signing in …"
      onSubmit={() => void submit()}
    >
      <Field label="Account name" width="m">
        <input autoComplete="off" value={username} onChange={(event) => setUsername(event.target.value)} />
      </Field>
      <Field label="Password" width="m">
        <input
          type="password"
          autoComplete="off"
          placeholder={accounts.steamPassword ? 'Saved' : undefined}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </Field>
    </AccountForm>
  );
}

function ApiKey({ accounts, onSaved }: AccountProps) {
  const [key, setKey] = useState('');
  const { save, pending, error } = useSave(onSaved);
  const confirm = useConfirm();

  const submit = async () => {
    if (await save({ steamApiKey: key.trim() }, 'Steam Web API key saved')) setKey('');
  };
  const remove = async () => {
    if (await confirm({ title: 'Remove the Steam Web API key?', message: 'The Workshop search stops working.', action: 'Remove', danger: true })) {
      await save({ steamApiKey: '' }, 'Steam Web API key removed');
    }
  };

  return (
    <AccountForm
      title="Steam Web API key"
      help={<ApiKeyHelp />}
      set={accounts.steamApiKey}
      error={error}
      dirty={key !== ''}
      pending={pending}
      canSave={key.trim() !== ''}
      saveLabel="Checking …"
      remove={accounts.steamApiKey ? { label: 'Remove key', onClick: () => void remove() } : undefined}
      onSubmit={() => void submit()}
    >
      <Field label={accounts.steamApiKey ? 'New key' : 'Key'} width="l">
        <input className="mono" autoComplete="off" value={key} onChange={(event) => setKey(event.target.value)} />
      </Field>
    </AccountForm>
  );
}

function AdminPassword({ accounts, onSaved }: AccountProps) {
  const [password, setPassword] = useState('');
  const { save, pending, error } = useSave(onSaved);
  const confirm = useConfirm();

  const submit = async () => {
    if (await save({ adminPassword: password }, 'Admin password saved')) setPassword('');
  };
  const remove = async () => {
    if (await confirm({ title: 'Remove the admin password?', message: 'Nobody can log in as admin in game.', action: 'Remove', danger: true })) {
      await save({ adminPassword: '' }, 'Admin password removed');
    }
  };

  return (
    <AccountForm
      title="In-game admin password"
      help={
        <>
          Type <code>#login</code> and this password in the game chat to get admin rights.
        </>
      }
      set={accounts.adminPassword}
      error={error}
      dirty={password !== ''}
      pending={pending}
      canSave={password !== ''}
      saveLabel="Saving …"
      remove={accounts.adminPassword ? { label: 'Remove password', onClick: () => void remove() } : undefined}
      onSubmit={() => void submit()}
    >
      <Field label={accounts.adminPassword ? 'New password' : 'Password'} width="m">
        <input type="password" autoComplete="off" value={password} onChange={(event) => setPassword(event.target.value)} />
      </Field>
    </AccountForm>
  );
}

