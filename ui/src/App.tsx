import { memo, useCallback, useEffect, useState, type ComponentType, type FormEvent } from 'react';
import type { Session } from '../../src/shared/types';
import { api, UNAUTHORIZED_EVENT } from './api';
import { Button, ErrorBoundary, Field } from './components';
import { Dialog, useConfirmDiscard } from './confirm';
import { ConfigProvider, SignedOutContext, StatusContext, StatusStore, useAction, useConfig } from './hooks';
import { BackupsIcon, ConfigIcon, ConsoleIcon, ModsIcon, OverviewIcon, TransferIcon, UsersIcon, type Icon } from './icons';
import { guardLeaving, hasUnsaved, useRoute } from './navigation';
import { Backups } from './pages/Backups';
import { Config } from './pages/Config';
import { Console } from './pages/Console';
import { ExportImport } from './pages/ExportImport';
import { Mods } from './pages/Mods';
import { Overview } from './pages/Overview';
import { Players } from './pages/Players';
import { ServerControls, StatusAnnouncer } from './ServerControls';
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
  { id: 'players', label: 'Players', icon: UsersIcon, component: Players, full: true },
  { id: 'mods', label: 'Mods', icon: ModsIcon, component: Mods },
  { id: 'config', label: 'Config', icon: ConfigIcon, component: Config, full: true },
  { id: 'backups', label: 'Backups', icon: BackupsIcon, component: Backups },
  { id: 'export-import', label: 'Export / Import', icon: TransferIcon, component: ExportImport },
];

export function App() {
  const [session, setSession] = useState<Session>();
  /** The session ended while something was unsaved: the login shows over the page, which stays. */
  const [relogin, setRelogin] = useState(false);

  const reload = useCallback(
    () =>
      api.session().then(setSession, () =>
        setSession((current) => ({ setupRequired: false, passwordFromEnv: false, ...current, authenticated: false })),
      ),
    [],
  );

  useEffect(() => {
    void reload();
    const onUnauthorized = () => {
      setRelogin(hasUnsaved());
      void reload();
    };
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
  if (!session.authenticated && !relogin) {
    return (
      <div className="center">
        <div className="card login">
          <h1>DayZ Server Manager</h1>
          <LoginForm onLogin={() => void reload()} />
        </div>
      </div>
    );
  }
  return (
    <Shell
      signedOut={!session.authenticated}
      onLogin={() => {
        setRelogin(false);
        void reload();
      }}
      onLogout={() => {
        setRelogin(false);
        setSession({ ...session, authenticated: false });
      }}
    />
  );
}

function LoginForm({ onLogin }: { onLogin: () => void }) {
  const [password, setPassword] = useState('');
  const { run, pending } = useAction();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await run(() => api.login(password))) onLogin();
  };

  return (
    <form className="stack" onSubmit={submit}>
      <Field label="Password">
        <input
          type="password"
          autoFocus
          data-autofocus
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </Field>
      <Button type="submit" variant="primary" disabled={pending || !password}>
        Sign in
      </Button>
    </form>
  );
}

interface ShellProps {
  /** The session ended; the page stays behind the login so unsaved changes survive */
  signedOut: boolean;
  onLogin: () => void;
  onLogout: () => void;
}

function Shell({ signedOut, onLogin, onLogout }: ShellProps) {
  const [statusStore] = useState(() => new StatusStore());
  const confirmDiscard = useConfirmDiscard();

  useEffect(() => (signedOut ? undefined : statusStore.start()), [statusStore, signedOut]);
  useEffect(() => guardLeaving(confirmDiscard), [confirmDiscard]);

  const signOut = async () => {
    if (await confirmDiscard()) void api.logout().finally(onLogout);
  };

  return (
    <SignedOutContext.Provider value={onLogout}>
      <StatusContext.Provider value={statusStore}>
        <ConfigProvider>
          <ShellLayout onSignOut={() => void signOut()} />
          {signedOut && (
            // Signing in is the only way on; Escape and a click outside do nothing.
            <Dialog title="Signed out" onClose={() => {}}>
              <p className="dialog-message">Sign in again to keep your unsaved changes.</p>
              <LoginForm onLogin={onLogin} />
            </Dialog>
          )}
        </ConfigProvider>
      </StatusContext.Provider>
    </SignedOutContext.Provider>
  );
}

function ShellLayout({ onSignOut }: { onSignOut: () => void }) {
  const route = useRoute();
  const page = PAGES.find((candidate) => candidate.id === route[0]) ?? PAGES[0]!;
  const { config } = useConfig();

  return (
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
        <Button variant="ghost" className="sign-out" onClick={onSignOut}>
          Sign out
        </Button>
      </aside>
      <main>
        <header className="app-header">
          <h1>{page.label}</h1>
          <ServerControls />
        </header>
        <StatusAnnouncer />
        <div className={`page ${page.full ? 'full' : ''}`}>
          {/* A new route starts without the failure of the last one. */}
          <ErrorBoundary key={route.join('/')}>
            <PageContent page={page} />
          </ErrorBoundary>
        </div>
      </main>
    </div>
  );
}

/** Renders again only when the page changes, or for the status and config it reads itself. */
const PageContent = memo(function PageContent({ page }: { page: Page }) {
  const Component = page.component;
  return <Component />;
});
