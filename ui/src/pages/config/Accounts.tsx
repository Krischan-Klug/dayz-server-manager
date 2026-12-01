import { useState, type FormEvent, type ReactNode } from 'react';
import type { Accounts as AccountsSummary, AccountsUpdate } from '../../../../src/shared/types';
import { api } from '../../api';
import { Badge, Banner, Button, Card, CardHeader, Field, Help, Loading } from '../../components';
import { messageOf, useLoad, useNotify } from '../../hooks';
import { ExternalIcon, KeyIcon } from '../../icons';

export const MIN_PASSWORD_LENGTH = 8;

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
  const { data, setData } = useLoad(api.accounts);
  if (!data) {
    return (
      <Card>
        <Loading />
      </Card>
    );
  }

  return (
    <div className="account-grid">
      <SteamAccount accounts={data} onSaved={setData} />
      <ApiKey accounts={data} onSaved={setData} />
      <AdminPassword accounts={data} onSaved={setData} />
      <ManagerPassword accounts={data} onSaved={setData} />
    </div>
  );
}

interface AccountProps {
  accounts: AccountsSummary;
  onSaved: (accounts: AccountsSummary) => void;
}

interface AccountFormProps {
  title: string;
  help?: ReactNode;
  set?: boolean;
  error?: string;
  actions?: ReactNode;
  onSubmit?: () => void;
  children: ReactNode;
}

function AccountForm({ title, help, set, error, actions, onSubmit, children }: AccountFormProps) {
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit?.();
  };

  return (
    <form className="card" onSubmit={submit}>
      <CardHeader
        icon={KeyIcon}
        title={
          <>
            {title}
            {help && <Help>{help}</Help>}
            {set !== undefined && <Badge tone={set ? 'ok' : 'muted'}>{set ? 'Set' : 'Not set'}</Badge>}
          </>
        }
        actions={actions}
      />
      {children}
      {error && <Banner kind="error">{error}</Banner>}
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
      onSubmit={() => void submit()}
      actions={
        <Button type="submit" disabled={pending || !username.trim() || !password}>
          {pending ? 'Signing in …' : 'Save'}
        </Button>
      }
    >
      <Field label="Account name">
        <input autoComplete="off" value={username} onChange={(event) => setUsername(event.target.value)} />
      </Field>
      <Field label="Password">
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

  const submit = async () => {
    if (await save({ steamApiKey: key.trim() }, 'Steam Web API key saved')) setKey('');
  };

  return (
    <AccountForm
      title="Steam Web API key"
      help={<ApiKeyHelp />}
      set={accounts.steamApiKey}
      error={error}
      onSubmit={() => void submit()}
      actions={
        <>
          {accounts.steamApiKey && (
            <Button variant="ghost-danger" disabled={pending} onClick={() => void save({ steamApiKey: '' }, 'Steam Web API key removed')}>
              Remove
            </Button>
          )}
          <Button type="submit" disabled={pending || !key.trim()}>
            {pending ? 'Checking …' : 'Save'}
          </Button>
        </>
      }
    >
      <Field label={accounts.steamApiKey ? 'New key' : 'Key'}>
        <input className="mono" autoComplete="off" value={key} onChange={(event) => setKey(event.target.value)} />
      </Field>
    </AccountForm>
  );
}

function AdminPassword({ accounts, onSaved }: AccountProps) {
  const [password, setPassword] = useState('');
  const { save, pending, error } = useSave(onSaved);

  const submit = async () => {
    if (await save({ adminPassword: password }, 'Admin password saved')) setPassword('');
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
      onSubmit={() => void submit()}
      actions={
        <>
          {accounts.adminPassword && (
            <Button variant="ghost-danger" disabled={pending} onClick={() => void save({ adminPassword: '' }, 'Admin password removed')}>
              Remove
            </Button>
          )}
          <Button type="submit" disabled={pending || !password}>
            Save
          </Button>
        </>
      }
    >
      <Field label={accounts.adminPassword ? 'New password' : 'Password'}>
        <input type="password" autoComplete="off" value={password} onChange={(event) => setPassword(event.target.value)} />
      </Field>
    </AccountForm>
  );
}

function ManagerPassword({ accounts, onSaved }: AccountProps) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const { save, pending, error } = useSave(onSaved);

  if (accounts.uiPasswordFromEnv) {
    return (
      <AccountForm title="Manager password">
        <p className="hint">
          Set by <code>UI_PASSWORD</code> in the environment.
        </p>
      </AccountForm>
    );
  }

  const submit = async () => {
    if (await save({ uiPassword: { current, next } }, 'Password changed. Every other browser is signed out.')) {
      setCurrent('');
      setNext('');
      setRepeat('');
    }
  };

  return (
    <AccountForm
      title="Manager password"
      error={error}
      onSubmit={() => void submit()}
      actions={
        <Button type="submit" disabled={pending || !current || next.length < MIN_PASSWORD_LENGTH || next !== repeat}>
          Save
        </Button>
      }
    >
      <Field label="Current password">
        <input type="password" autoComplete="current-password" value={current} onChange={(event) => setCurrent(event.target.value)} />
      </Field>
      <Field label="New password" help={`At least ${MIN_PASSWORD_LENGTH} characters.`}>
        <input type="password" autoComplete="new-password" value={next} onChange={(event) => setNext(event.target.value)} />
      </Field>
      <Field label="New password again" error={repeat !== '' && repeat !== next && 'The passwords do not match.'}>
        <input type="password" autoComplete="new-password" value={repeat} onChange={(event) => setRepeat(event.target.value)} />
      </Field>
    </AccountForm>
  );
}
