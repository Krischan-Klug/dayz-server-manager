import { useCallback, useEffect, useMemo, useState, type ComponentType, type FormEvent } from 'react';
import type { Session } from '../../src/shared/types';
import { api, UNAUTHORIZED_EVENT } from './api';
import { Button, Field } from './components';
import { StatusContext, useAction, useLoad, useRoute } from './hooks';
import { BackupsIcon, ConfigIcon, ConsoleIcon, ModsIcon, OverviewIcon, TransferIcon, type Icon } from './icons';
import { Backups } from './pages/Backups';
import { Config } from './pages/Config';
import { Console } from './pages/Console';
import { ExportImport } from './pages/ExportImport';
import { Mods } from './pages/Mods';
import { Overview } from './pages/Overview';
import { ServerControls } from './ServerControls';
import { Setup } from './Setup';

interface Page {
  id: string;
  label: string;
  icon: Icon;
  component: ComponentType;
  /** Uses the full width for a log, editors and tables */
  full?: boolean;
}

const PAGES: Page[] = [
  { id: 'overview', label: 'Overview', icon: OverviewIcon, component: Overview },
  { id: 'console', label: 'Console', icon: ConsoleIcon, component: Console, full: true },
  { id: 'mods', label: 'Mods', icon: ModsIcon, component: Mods },
  { id: 'config', label: 'Config', icon: ConfigIcon, component: Config, full: true },
  { id: 'backups', label: 'Backups', icon: BackupsIcon, component: Backups },
  { id: 'export-import', label: 'Export / Import', icon: TransferIcon, component: ExportImport },
];

export function App() {
  const [session, setSession] = useState<Session>();

  const reload = useCallback(
    () =>
      api.session().then(setSession, () =>
        setSession((current) => ({ setupRequired: false, passwordFromEnv: false, ...current, authenticated: false })),
      ),
    [],
  );

  useEffect(() => {
    void reload();
    const onUnauthorized = () => void reload();
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, [reload]);

  if (!session) return null;
  // With UI_PASSWORD the login comes first; without it the wizard starts by choosing the password.
  if (session.setupRequired && (session.authenticated || !session.passwordFromEnv)) {
    return (
      <Setup
        askPassword={!session.passwordFromEnv}
        onDone={() => {
          window.location.hash = '#/overview';
          void reload();
        }}
      />
    );
  }
  if (!session.authenticated) return <Login onLogin={() => void reload()} />;
  return <Shell onLogout={() => setSession({ ...session, authenticated: false })} />;
}

function Login({ onLogin }: { onLogin: () => void }) {
  const [password, setPassword] = useState('');
  const { run, pending } = useAction();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await run(() => api.login(password))) onLogin();
  };

  return (
    <div className="center">
      <form className="card login" onSubmit={submit}>
        <h1>DayZ Server Manager</h1>
        <Field label="Password">
          <input
            type="password"
            autoFocus
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </Field>
        <Button type="submit" variant="primary" disabled={pending || !password}>
          Sign in
        </Button>
      </form>
    </div>
  );
}

function Shell({ onLogout }: { onLogout: () => void }) {
  const [id] = useRoute();
  const page = PAGES.find((candidate) => candidate.id === id) ?? PAGES[0]!;
  const { data: status, reload: refresh } = useLoad(api.status, 2000);
  const { data: config } = useLoad(api.config);
  const statusContext = useMemo(() => ({ status, refresh }), [status, refresh]);
  const Page = page.component;

  return (
    <StatusContext.Provider value={statusContext}>
      <div className="shell">
        <aside className="sidebar">
          <div className="brand">
            <strong>DayZ Server Manager</strong>
            <span>{config?.instance.name ?? ' '}</span>
          </div>
          <nav aria-label="Main">
            {PAGES.map((candidate) => (
              <a
                key={candidate.id}
                href={`#/${candidate.id}`}
                className={candidate === page ? 'active' : ''}
                aria-current={candidate === page ? 'page' : undefined}
              >
                <candidate.icon />
                {candidate.label}
              </a>
            ))}
          </nav>
          <Button variant="ghost" className="sign-out" onClick={() => void api.logout().finally(onLogout)}>
            Sign out
          </Button>
        </aside>
        <main>
          <header className="app-header">
            <h1>{page.label}</h1>
            <ServerControls />
          </header>
          <div className={`page ${page.full ? 'full' : ''}`}>
            <Page />
          </div>
        </main>
      </div>
    </StatusContext.Provider>
  );
}
