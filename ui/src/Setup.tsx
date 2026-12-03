import { useState, type FormEvent, type ReactNode } from 'react';
import { MIN_PASSWORD_LENGTH, USER_NAME, USER_NAME_RULE } from '../../src/shared/roles';
import { MAX_PLAYERS } from '../../src/shared/settings';
import type { SetupInfo, SetupServer } from '../../src/shared/types';
import { api, ApiError } from './api';
import { useAction, useLoad } from './async';
import { Banner, Button, Check, Field, LoadingCard, NumberInput, numberError } from './components';
import { ApiKeyHelp, SteamAccountHelp } from './pages/config/Accounts';

type Step = 'owner' | 'steam' | 'apiKey' | 'server' | 'finish';

const LABELS: Record<Step, string> = {
  owner: 'Owner',
  steam: 'Steam account',
  apiKey: 'Workshop key',
  server: 'Server',
  finish: 'Finish',
};

interface Form {
  /** The one-time code from the manager log, while the setup is open to anyone */
  code: string;
  ownerName: string;
  ownerPassword: string;
  ownerPasswordRepeat: string;
  steamUsername: string;
  steamPassword: string;
  withoutSteam: boolean;
  steamApiKey: string;
  adminPassword: string;
  /** The player limit as typed, like the config forms keep numbers */
  server: Omit<SetupServer, 'maxPlayers'> & { maxPlayers: string };
}

const steamOf = (form: Form) => JSON.stringify([form.steamUsername.trim(), form.steamPassword]);
/** Names are kept in lowercase; the manager compares them ignoring case. */
const ownerNameOf = (form: Form) => form.ownerName.trim().toLowerCase();

function isValid(step: Step, form: Form, info: SetupInfo, first: boolean): boolean {
  if (first && info.codeRequired && !form.code.trim()) return false;
  switch (step) {
    case 'owner':
      return USER_NAME.test(ownerNameOf(form)) && form.ownerPassword.length >= MIN_PASSWORD_LENGTH && form.ownerPassword === form.ownerPasswordRepeat;
    case 'steam':
      return form.withoutSteam || (form.steamUsername.trim() !== '' && form.steamPassword !== '');
    case 'server':
      return form.server.name.trim() !== '' && numberError(form.server.maxPlayers, 1, MAX_PLAYERS) === undefined;
    default:
      return true;
  }
}

/**
 * First-run setup: one screen per step, everything kept while going back and forth, saved in one
 * request at the end. The Steam login and the API key are checked with Steam on "Next". It only
 * saves: installing and starting the server is the Start button's.
 */
export function Setup({ askOwner, onDone }: { askOwner: boolean; onDone: () => void }) {
  const { data: info, error, reload } = useLoad(api.setupInfo);
  return (
    <div className="setup">
      <h1>DayZ Server Manager</h1>
      {info ? <Wizard info={info} askOwner={askOwner} onDone={onDone} /> : <LoadingCard error={error} onRetry={() => void reload()} />}
    </div>
  );
}

function Wizard({ info: loaded, askOwner, onDone }: { info: SetupInfo; askOwner: boolean; onDone: () => void }) {
  const steps: Step[] = [...(askOwner ? (['owner'] as const) : []), 'steam', 'apiKey', 'server', 'finish'];
  const [info, setInfo] = useState(loaded);
  const [index, setIndex] = useState(0);
  const [form, setForm] = useState<Form>(() => ({
    code: '',
    ownerName: '',
    ownerPassword: '',
    ownerPasswordRepeat: '',
    steamUsername: '',
    steamPassword: '',
    withoutSteam: false,
    steamApiKey: '',
    adminPassword: '',
    server: { ...loaded.server, maxPlayers: String(loaded.server.maxPlayers) },
  }));
  /** What passed the check with Steam, so going back and forth does not ask again */
  const [checked, setChecked] = useState({ steam: '', apiKey: '' });
  // A failed check or save stays on this step with Steam's answer.
  const { run, pending, error: problem, clearError } = useAction({ inline: true });
  /** The manager refused the setup code: shown at its field on the first step */
  const [codeError, setCodeError] = useState<string>();
  const step = steps[index]!;
  const valid = isValid(step, form, info, index === 0);
  const code = info.codeRequired ? form.code.trim() : undefined;

  const patch = (changes: Partial<Form>) => {
    setForm({ ...form, ...changes });
    if ('code' in changes) setCodeError(undefined);
    clearError();
  };

  /** Runs a request to the manager; a refused setup code leads back to its field. */
  const attempt = (action: () => Promise<void>) =>
    run(async () => {
      try {
        await action();
      } catch (error) {
        if (!(code !== undefined && error instanceof ApiError && error.status === 403)) throw error;
        setCodeError(error.message);
        setIndex(0);
      }
    });
  const go = (to: number) => {
    setIndex(to);
    clearError();
  };

  const next = async (event: FormEvent) => {
    event.preventDefault();
    if (pending || !valid) return;
    const advance = () => go(index + 1);

    if (step === 'steam' && !form.withoutSteam && checked.steam !== steamOf(form)) {
      return attempt(async () => {
        await api.verifySteam(form.steamUsername.trim(), form.steamPassword, code);
        setChecked({ ...checked, steam: steamOf(form) });
        setInfo({ ...info, steamcmdInstalled: true });
        advance();
      });
    }
    const key = form.steamApiKey.trim();
    if (step === 'apiKey' && key && checked.apiKey !== key) {
      return attempt(async () => {
        await api.verifyApiKey(key, code);
        setChecked({ ...checked, apiKey: key });
        advance();
      });
    }
    if (step === 'finish') {
      const steam = !form.withoutSteam;
      return attempt(async () => {
        await api.setup({
          code,
          ...(askOwner && { owner: { name: ownerNameOf(form), password: form.ownerPassword } }),
          steamUsername: steam ? form.steamUsername.trim() : '',
          steamPassword: steam ? form.steamPassword : '',
          steamApiKey: key,
          adminPassword: form.adminPassword,
          server: { ...form.server, name: form.server.name.trim(), maxPlayers: Number(form.server.maxPlayers) },
        });
        onDone();
      });
    }
    advance();
  };

  return (
    <>
      <ol className="stepper bare-list">
        {steps.map((candidate, at) => (
          <li key={candidate} className={at === index ? 'on' : at < index ? 'done' : ''} aria-current={at === index ? 'step' : undefined}>
            {LABELS[candidate]}
          </li>
        ))}
      </ol>

      <form className="card" onSubmit={(event) => void next(event)}>
        {index === 0 && info.codeRequired && (
          <Field
            label="Setup code"
            help={
              <>
                Printed in the manager's log: <code>docker compose logs manager</code>
              </>
            }
            error={codeError}
          >
            <input className="mono" autoComplete="off" value={form.code} onChange={(event) => patch({ code: event.target.value })} />
          </Field>
        )}
        <StepContent step={step} form={form} info={info} askOwner={askOwner} patch={patch} />
        {problem && <Banner kind="error">{problem}</Banner>}
        <div className="row card-foot">
          <Button variant="ghost" disabled={index === 0 || pending} onClick={() => go(index - 1)}>
            Back
          </Button>
          <Progress step={step} info={info} pending={pending} />
          <Button type="submit" variant="primary" disabled={pending || !valid}>
            {nextLabel(step, form, info)}
          </Button>
        </div>
      </form>
    </>
  );
}

function nextLabel(step: Step, form: Form, info: SetupInfo): string {
  if (step === 'apiKey' && !form.steamApiKey.trim()) return 'Skip';
  if (step === 'finish') return 'Finish';
  return 'Next';
}

/** What a long request is doing; the live region stays mounted so screen readers announce it. */
function Progress({ step, info, pending }: { step: Step; info: SetupInfo; pending: boolean }) {
  const text: Partial<Record<Step, string>> = {
    steam: info.steamcmdInstalled ? 'Signing in to Steam …' : 'Installing SteamCMD and signing in. This takes a minute or two …',
    apiKey: 'Checking the key with Steam …',
    finish: 'Saving …',
  };
  return (
    <p className="hint grow" role="status">
      {pending && text[step]}
    </p>
  );
}

interface StepProps {
  step: Step;
  form: Form;
  info: SetupInfo;
  askOwner: boolean;
  patch: (changes: Partial<Form>) => void;
}

function StepContent({ step, form, info, askOwner, patch }: StepProps) {
  const server = form.server;
  const patchServer = (changes: Partial<Form['server']>) => patch({ server: { ...server, ...changes } });

  switch (step) {
    case 'owner': {
      const name = ownerNameOf(form);
      return (
        <>
          <h2>Owner</h2>
          <p className="hint">You sign in to this page with this name and password.</p>
          <Field label="Name" help={`${USER_NAME_RULE}.`} error={name !== '' && !USER_NAME.test(name) && 'Not a valid name.'}>
            <input autoFocus autoComplete="username" value={form.ownerName} onChange={(event) => patch({ ownerName: event.target.value })} />
          </Field>
          <Field label="Password" help={`At least ${MIN_PASSWORD_LENGTH} characters.`}>
            <input type="password" autoComplete="new-password" value={form.ownerPassword} onChange={(event) => patch({ ownerPassword: event.target.value })} />
          </Field>
          <Field
            label="Password again"
            error={form.ownerPasswordRepeat !== '' && form.ownerPasswordRepeat !== form.ownerPassword && 'The passwords do not match.'}
          >
            <input
              type="password"
              autoComplete="new-password"
              value={form.ownerPasswordRepeat}
              onChange={(event) => patch({ ownerPasswordRepeat: event.target.value })}
            />
          </Field>
        </>
      );
    }

    case 'steam':
      return (
        <>
          <h2>Steam account</h2>
          <SteamAccountHelp />
          <fieldset className="plain" disabled={form.withoutSteam}>
            <Field label="Account name">
              <input autoFocus autoComplete="off" value={form.steamUsername} onChange={(event) => patch({ steamUsername: event.target.value })} />
            </Field>
            <Field label="Password">
              <input type="password" autoComplete="off" value={form.steamPassword} onChange={(event) => patch({ steamPassword: event.target.value })} />
            </Field>
          </fieldset>
          {info.serverInstalled ? (
            <>
              <Check label="Continue without a Steam account" checked={form.withoutSteam} onChange={(withoutSteam) => patch({ withoutSteam })} />
              {form.withoutSteam && <Banner kind="warn">Game updates and mods will not work until a Steam account is added under Config → Accounts.</Banner>}
            </>
          ) : (
            <p className="hint">Needed to download the server.</p>
          )}
        </>
      );

    case 'apiKey':
      return (
        <>
          <h2>
            Steam Web API key <span className="hint">optional</span>
          </h2>
          <ApiKeyHelp />
          <Field label="Key">
            <input className="mono" autoFocus autoComplete="off" value={form.steamApiKey} onChange={(event) => patch({ steamApiKey: event.target.value })} />
          </Field>
        </>
      );

    case 'server':
      return (
        <>
          <h2>Server</h2>
          <div className="form-grid">
            <Field label="Server name">
              <input autoFocus value={server.name} onChange={(event) => patchServer({ name: event.target.value })} />
            </Field>
            <Field label="Max players" error={numberError(server.maxPlayers, 1, MAX_PLAYERS)}>
              <NumberInput value={server.maxPlayers} min={1} max={MAX_PLAYERS} onChange={(maxPlayers) => patchServer({ maxPlayers })} />
            </Field>
            <Field label="Join password" help="Empty means anyone can join.">
              <input autoComplete="off" value={server.password} onChange={(event) => patchServer({ password: event.target.value })} />
            </Field>
            <Field
              label="Admin password"
              help={
                <>
                  Optional. Type <code>#login</code> and this password in the game chat to get admin rights.
                </>
              }
            >
              <input type="password" autoComplete="off" value={form.adminPassword} onChange={(event) => patch({ adminPassword: event.target.value })} />
            </Field>
          </div>
        </>
      );

    case 'finish':
      return (
        <>
          <h2>Ready</h2>
          <dl className="facts">
            <Summary label="Owner">{askOwner ? ownerNameOf(form) : 'Set by UI_PASSWORD'}</Summary>
            <Summary label="Steam account">{form.withoutSteam ? 'None' : form.steamUsername.trim()}</Summary>
            <Summary label="Steam Web API key">{form.steamApiKey.trim() ? 'Set' : 'Not set'}</Summary>
            <Summary label="Server name">{server.name.trim()}</Summary>
            <Summary label="Max players">{server.maxPlayers}</Summary>
            <Summary label="Join password">{server.password ? 'Set' : 'None'}</Summary>
            <Summary label="Admin password">{form.adminPassword ? 'Set' : 'Not set'}</Summary>
          </dl>
          {!info.serverInstalled && (
            <p className="hint">
              Nothing is downloaded yet. Install the server afterwards with <strong>Install and start</strong> at the top right; to take over an existing setup, import its
              config package first.
            </p>
          )}
        </>
      );
  }
}

function Summary({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
