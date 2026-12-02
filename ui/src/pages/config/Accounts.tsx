import { useState, type ReactNode } from 'react';
import type { Accounts as AccountsSummary, AccountsUpdate } from '../../../../src/shared/types';
import { api } from '../../api';
import { useAction, useLoad } from '../../async';
import { Badge, Button, Field, Fields, Help, LoadingCard, SettingsForm } from '../../components';
import { useConfirm } from '../../confirm';
import { ExternalIcon, KeyIcon } from '../../icons';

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

/** The accounts the manager uses. Secrets are write-only, shown as set or not set. */
export function Accounts() {
  const { data, error, reload, setData } = useLoad(api.accounts);
  if (!data) return <LoadingCard error={error} onRetry={() => void reload()} />;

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

/** Saves a change to the accounts; Steam's answer to a failed check stays visible in the form. */
function useSave(onSaved: (accounts: AccountsSummary) => void) {
  const { run, pending, error, clearError } = useAction({ inline: true });
  const save = (update: AccountsUpdate, success: string) => run(async () => onSaved(await api.updateAccounts(update)), success);
  return { save, pending, error, clearError };
}

/** The title of an account card: its name, what it is for, and whether it is set. */
function AccountTitle({ title, help, set }: { title: string; help: ReactNode; set: boolean }) {
  return (
    <>
      {title}
      <Help topic={title}>{help}</Help>
      <Badge tone={set ? 'ok' : 'muted'}>{set ? 'Set' : 'Not set'}</Badge>
    </>
  );
}

/** A destructive action at the foot of an account card. */
function RemoveButton({ label, pending, onClick }: { label: string; pending: boolean; onClick: () => void }) {
  return (
    <Button variant="ghost-danger" disabled={pending} onClick={onClick}>
      {label}
    </Button>
  );
}

function SteamAccount({ accounts, onSaved }: AccountProps) {
  const [username, setUsername] = useState(accounts.steamUsername);
  const [password, setPassword] = useState('');
  const { save, pending, error, clearError } = useSave(onSaved);
  const name = username.trim();
  const dirty = name !== accounts.steamUsername || password !== '';

  const submit = async () => {
    if (await save({ steam: { username: name, password } }, 'Steam account saved')) setPassword('');
  };
  const discard = () => {
    setUsername(accounts.steamUsername);
    setPassword('');
    clearError();
  };

  return (
    <SettingsForm
      title={<AccountTitle title="Steam account" help={<SteamAccountHelp />} set={accounts.steamPassword} />}
      icon={KeyIcon}
      dirty={dirty}
      invalid={name === '' || password === ''}
      pending={pending}
      error={error}
      onSave={() => void submit()}
      onDiscard={discard}
    >
      <Fields>
        <Field label="Account name" error={dirty && name === '' && 'Required'} width="m">
          <input autoComplete="off" value={username} onChange={(event) => setUsername(event.target.value)} />
        </Field>
        <Field label="Password" error={dirty && password === '' && 'Needed to sign in'} width="m">
          <input
            type="password"
            autoComplete="off"
            placeholder={accounts.steamPassword ? 'Saved' : undefined}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </Field>
      </Fields>
    </SettingsForm>
  );
}

function ApiKey({ accounts, onSaved }: AccountProps) {
  const [key, setKey] = useState('');
  const { save, pending, error, clearError } = useSave(onSaved);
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
    <SettingsForm
      title={<AccountTitle title="Steam Web API key" help={<ApiKeyHelp />} set={accounts.steamApiKey} />}
      icon={KeyIcon}
      dirty={key !== ''}
      invalid={key.trim() === ''}
      pending={pending}
      error={error}
      onSave={() => void submit()}
      onDiscard={() => {
        setKey('');
        clearError();
      }}
      footer={accounts.steamApiKey && <RemoveButton label="Remove key" pending={pending} onClick={() => void remove()} />}
    >
      <Field label={accounts.steamApiKey ? 'New key' : 'Key'} width="l">
        <input className="mono" autoComplete="off" value={key} onChange={(event) => setKey(event.target.value)} />
      </Field>
    </SettingsForm>
  );
}

function AdminPassword({ accounts, onSaved }: AccountProps) {
  const [password, setPassword] = useState('');
  const { save, pending, error, clearError } = useSave(onSaved);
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
    <SettingsForm
      title={
        <AccountTitle
          title="In-game admin password"
          help={
            <>
              Type <code>#login</code> and this password in the game chat to get admin rights.
            </>
          }
          set={accounts.adminPassword}
        />
      }
      icon={KeyIcon}
      dirty={password !== ''}
      pending={pending}
      error={error}
      onSave={() => void submit()}
      onDiscard={() => {
        setPassword('');
        clearError();
      }}
      footer={accounts.adminPassword && <RemoveButton label="Remove password" pending={pending} onClick={() => void remove()} />}
    >
      <Field label={accounts.adminPassword ? 'New password' : 'Password'} width="m">
        <input type="password" autoComplete="off" value={password} onChange={(event) => setPassword(event.target.value)} />
      </Field>
    </SettingsForm>
  );
}
