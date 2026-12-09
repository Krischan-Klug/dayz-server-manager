import { useState, type FormEvent } from 'react';
import { measureOf } from '../../src/shared/progress';
import { MIN_PASSWORD_LENGTH, USER_NAME, USER_NAME_RULE } from '../../src/shared/roles';
import type { SetupInfo } from '../../src/shared/types';
import { api, ApiError, needsGuardCode } from './api';
import { useAction, useLoad } from './async';
import { Banner, Button, Check, Field, LoadingCard, ProgressBar } from './components';
import { CheckIcon, StartIcon, TransferIcon } from './icons';
import { ApiKeyHelp, SteamAccountHelp } from './pages/config/Accounts';
import './Setup.css';

type Step = 'welcome' | 'owner' | 'steam' | 'apiKey';

const LABELS: Record<Step, string> = {
  welcome: 'Welcome',
  owner: 'Owner',
  steam: 'Steam account',
  apiKey: 'Workshop search',
};

/** How often the wizard asks where the Steam check is */
const CHECK_POLL_MS = 1000;

interface Form {
  /** The one-time code from the manager log, while the setup is open to anyone */
  code: string;
  ownerName: string;
  ownerPassword: string;
  ownerPasswordRepeat: string;
  steamUsername: string;
  steamPassword: string;
  /** The Steam Guard code of the account, asked for once the check says the account needs one */
  guardCode: string;
  askGuard: boolean;
  withoutSteam: boolean;
  steamApiKey: string;
}

const EMPTY: Form = {
  code: '',
  ownerName: '',
  ownerPassword: '',
  ownerPasswordRepeat: '',
  steamUsername: '',
  steamPassword: '',
  guardCode: '',
  askGuard: false,
  withoutSteam: false,
  steamApiKey: '',
};

const steamOf = (form: Form) => JSON.stringify([form.steamUsername.trim(), form.steamPassword]);
/** Names are kept in lowercase; the manager compares them ignoring case. */
const ownerNameOf = (form: Form) => form.ownerName.trim().toLowerCase();

function isValid(step: Step, form: Form, info: SetupInfo): boolean {
  switch (step) {
    case 'welcome':
      return !info.codeRequired || form.code.trim() !== '';
    case 'owner':
      return USER_NAME.test(ownerNameOf(form)) && form.ownerPassword.length >= MIN_PASSWORD_LENGTH && form.ownerPassword === form.ownerPasswordRepeat;
    case 'steam':
      return form.withoutSteam || (form.steamUsername.trim() !== '' && form.steamPassword !== '' && (!form.askGuard || form.guardCode.trim() !== ''));
    case 'apiKey':
      return true;
  }
}

interface SetupProps {
  /** Without a built-in owner, the wizard creates the first one */
  askOwner: boolean;
  /** The setup is saved and the user signed in; `page` is where they chose to go on */
  onDone: (page: string) => void;
}

/**
 * First-run setup: one screen per step, everything kept while going back and forth, saved in one
 * request after the last step. The Steam login and the API key are checked with Steam on the way.
 * It only saves: the closing page says what comes next, and downloads nothing either.
 */
export function Setup({ askOwner, onDone }: SetupProps) {
  const { data: info, error, reload } = useLoad(api.setupInfo);
  return (
    <div className="setup">
      <h1>DayZ Server Manager</h1>
      {info ? <Wizard info={info} askOwner={askOwner} onDone={onDone} /> : <LoadingCard error={error} onRetry={() => void reload()} />}
    </div>
  );
}

function Wizard({ info: loaded, askOwner, onDone }: SetupProps & { info: SetupInfo }) {
  const steps: Step[] = ['welcome', ...(askOwner ? (['owner'] as const) : []), 'steam', 'apiKey'];
  const [info, setInfo] = useState(loaded);
  const [index, setIndex] = useState(0);
  const [form, setForm] = useState(EMPTY);
  /** What passed the check with Steam, so going back and forth does not ask again */
  const [checked, setChecked] = useState({ steam: '', apiKey: '' });
  const [saved, setSaved] = useState(false);
  // A failed check or save stays on this step with Steam's answer.
  const { run, pending, error: problem, clearError } = useAction({ inline: true });
  /** The manager refused the setup code: shown at its field on the first step */
  const [codeError, setCodeError] = useState<string>();
  const step = steps[index]!;
  const last = index === steps.length - 1;
  const valid = isValid(step, form, info);
  const code = info.codeRequired ? form.code.trim() : undefined;
  const key = form.steamApiKey.trim();
  const checksSteam = step === 'steam' && !form.withoutSteam && checked.steam !== steamOf(form);
  const checksKey = step === 'apiKey' && key !== '' && checked.apiKey !== key;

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

  const save = () =>
    api.setup({
      code,
      ...(askOwner && { owner: { name: ownerNameOf(form), password: form.ownerPassword } }),
      steamUsername: form.withoutSteam ? '' : form.steamUsername.trim(),
      steamPassword: form.withoutSteam ? '' : form.steamPassword,
      steamApiKey: key,
    });

  const next = (event: FormEvent) => {
    event.preventDefault();
    if (pending || !valid) return;
    void attempt(async () => {
      if (checksSteam) {
        try {
          await api.verifySteam(form.steamUsername.trim(), form.steamPassword, code, form.askGuard ? form.guardCode.trim() : undefined);
        } catch (error) {
          // Steam Guard is on: the field for its code appears, and the same step goes on with it.
          if (needsGuardCode(error)) setForm({ ...form, askGuard: true });
          throw error;
        }
        setChecked({ ...checked, steam: steamOf(form) });
        setForm({ ...form, guardCode: '', askGuard: false });
        setInfo({ ...info, steamcmdInstalled: true });
      }
      if (checksKey) {
        await api.verifyApiKey(key, code);
        setChecked({ ...checked, apiKey: key });
      }
      if (!last) return go(index + 1);
      await save();
      setSaved(true);
    });
  };

  if (saved) {
    return (
      <>
        <Stepper steps={steps} current={steps.length} />
        <Done serverInstalled={info.serverInstalled} onDone={onDone} />
      </>
    );
  }

  return (
    <>
      <Stepper steps={steps} current={index} />
      <form className="card setup-card" onSubmit={next}>
        <StepContent step={step} form={form} info={info} askOwner={askOwner} codeError={codeError} patch={patch} />
        {problem && <Banner kind="error">{problem}</Banner>}
        {pending && checksSteam && <SteamCheck installs={!info.steamcmdInstalled} />}
        <div className="row card-foot">
          {index > 0 && (
            <Button variant="ghost" disabled={pending} onClick={() => go(index - 1)}>
              Back
            </Button>
          )}
          {/* Stays mounted, so a screen reader announces the text that appears in it. */}
          <p className="hint grow" role="status">
            {pending && (checksSteam ? 'Checking the Steam account …' : checksKey ? 'Checking the key with Steam …' : 'Saving …')}
          </p>
          <Button type="submit" variant="primary" disabled={pending || !valid}>
            {actionLabel(step, last, key)}
          </Button>
        </div>
      </form>
    </>
  );
}

function actionLabel(step: Step, last: boolean, key: string): string {
  if (step === 'welcome') return 'Get started';
  if (!last) return 'Next';
  return key ? 'Finish' : 'Finish without a key';
}

/** The steps in order, each with its number, or a mark once it is done. */
function Stepper({ steps, current }: { steps: Step[]; current: number }) {
  return (
    <ol className="stepper bare-list">
      {steps.map((step, at) => (
        <li key={step} className={at === current ? 'on' : at < current ? 'done' : undefined} aria-current={at === current ? 'step' : undefined}>
          <span className="step-mark">{at < current ? <CheckIcon /> : at + 1}</span>
          <span className="ellipsis">{LABELS[step]}</span>
          {at < current && <span className="sr-only">, done</span>}
        </li>
      ))}
    </ol>
  );
}

/**
 * Where the Steam check is, asked from the manager while the check's own request is pending. The
 * text changes with every answer, so it is not a live region; the form announces the check once.
 */
function SteamCheck({ installs }: { installs: boolean }) {
  const { data } = useLoad(api.steamCheck, { every: CHECK_POLL_MS });
  const progress = data?.progress ?? null;
  const measure = progress && measureOf(progress);
  return (
    <div className="operation">
      <div className="operation-head">
        <span>{progress?.step ?? 'Starting SteamCMD'}</span>
        {measure && <span className="hint">{measure}</span>}
      </div>
      <ProgressBar progress={progress} label="Steam account check" />
      {installs && <span className="hint">The first check downloads SteamCMD and lets it update itself. That takes a minute or two.</span>}
    </div>
  );
}

interface StepProps {
  step: Step;
  form: Form;
  info: SetupInfo;
  askOwner: boolean;
  codeError: string | undefined;
  patch: (changes: Partial<Form>) => void;
}

function StepContent({ step, form, info, askOwner, codeError, patch }: StepProps) {
  switch (step) {
    case 'welcome':
      return (
        <>
          <h2>Welcome</h2>
          <p>A few steps connect the manager to Steam. Nothing is downloaded or started on the way; that stays your decision afterwards.</p>
          <div className="stack tight">
            <h3>What you need</h3>
            <ul className="hints">
              {askOwner && <li>A name and a password for yourself, to sign in to this page.</li>}
              <li>
                {info.serverInstalled ? 'For game updates and mods: a' : 'A'} Steam account that owns DayZ. With Steam Guard on, the check asks for its code once. A separate
                account for the server works well.
              </li>
              <li>Optional: a Steam Web API key, for the Workshop search.</li>
            </ul>
          </div>
          {info.codeRequired && (
            <Field
              label="Setup code"
              help={
                <>
                  Printed in the manager's log: <code>docker compose logs manager</code>
                </>
              }
              error={codeError}
            >
              <input className="mono" autoFocus autoComplete="off" value={form.code} onChange={(event) => patch({ code: event.target.value })} />
            </Field>
          )}
        </>
      );

    case 'owner': {
      const name = ownerNameOf(form);
      return (
        <>
          <h2>Owner</h2>
          <p className="hint">You sign in to this page with this name and password.</p>
          <Field label="Name" help={`${USER_NAME_RULE}.`} error={name !== '' && !USER_NAME.test(name) && 'Not a valid name.'}>
            <input autoFocus autoComplete="username" value={form.ownerName} onChange={(event) => patch({ ownerName: event.target.value })} />
          </Field>
          <Field
            label="Password"
            help={`At least ${MIN_PASSWORD_LENGTH} characters.`}
            error={form.ownerPassword !== '' && form.ownerPassword.length < MIN_PASSWORD_LENGTH && `At least ${MIN_PASSWORD_LENGTH} characters.`}
          >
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
          <p className="hint">
            {info.serverInstalled ? 'Downloads game updates and mods.' : 'Downloads the server and the mods.'} It is checked with a sign-in to Steam, nothing else.
          </p>
          <SteamAccountHelp />
          <fieldset className="plain" disabled={form.withoutSteam}>
            <Field label="Account name">
              <input autoFocus autoComplete="off" value={form.steamUsername} onChange={(event) => patch({ steamUsername: event.target.value })} />
            </Field>
            <Field label="Password">
              <input type="password" autoComplete="off" value={form.steamPassword} onChange={(event) => patch({ steamPassword: event.target.value })} />
            </Field>
            {form.askGuard && (
              <Field label="Steam Guard code" help="From the e-mail Steam just sent, or from your authenticator app.">
                <input className="mono" autoFocus autoComplete="one-time-code" value={form.guardCode} onChange={(event) => patch({ guardCode: event.target.value })} />
              </Field>
            )}
          </fieldset>
          {info.serverInstalled && (
            <>
              <Check label="Continue without a Steam account" checked={form.withoutSteam} onChange={(withoutSteam) => patch({ withoutSteam })} />
              {form.withoutSteam && <Banner kind="warn">Game updates and mods will not work until a Steam account is added under Config → Access & permissions.</Banner>}
            </>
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
          <p className="hint">It can be added later under Config → Access & permissions.</p>
        </>
      );
  }
}

/**
 * The closing page, once the setup is saved: what comes next, as two ways to go on. Both only open
 * a page: the first download starts when someone presses the button for it.
 */
function Done({ serverInstalled, onDone }: { serverInstalled: boolean; onDone: (page: string) => void }) {
  return (
    <section className="card setup-card">
      <h2>The manager is set up</h2>
      <p>
        {serverInstalled
          ? 'The server is installed already and starts when you ask for it.'
          : 'Nothing has been downloaded yet: the server is installed when you ask for it. How do you want to go on?'}
      </p>
      <div className="choices">
        <button type="button" className="choice" onClick={() => onDone('#/config/export-import')}>
          <TransferIcon />
          <strong>Take over an existing setup</strong>
          <span className="hint">
            Import a config package from another instance: its mission, mods and config files.
            {!serverInstalled && ' Install the server afterwards.'}
          </span>
        </button>
        <button type="button" className="choice" onClick={() => onDone('#/overview')}>
          <StartIcon />
          <strong>{serverInstalled ? 'Go to the Overview' : 'Start fresh'}</strong>
          <span className="hint">
            {serverInstalled ? (
              <>
                <b>Start</b> next to the server's state starts the server.
              </>
            ) : (
              <>
                Opens the Overview. <b>Install and start</b> next to the server's state downloads the server (several gigabytes) and the mods.
              </>
            )}
          </span>
        </button>
      </div>
      <p className="hint">
        Server name, player limit and join password are set under Config → Game settings, best before the first start. A new server has no join password: anyone
        can join it.
      </p>
    </section>
  );
}
