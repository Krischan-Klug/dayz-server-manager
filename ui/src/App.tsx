import { memo, useCallback, useEffect, useRef, useState, type ComponentType, type FormEvent } from 'react';
import { can, type Permission } from '../../src/shared/roles';
import type { Session, SessionUser } from '../../src/shared/types';
import { api, UNAUTHORIZED_EVENT } from './api';
import { Button, ErrorBoundary, Field, NotAllowed } from './components';
import { Dialog, useConfirmDiscard } from './confirm';
import { ConfigProvider, StatusContext, StatusStore, useAction, UserContext, useStatusOf, useUser } from './hooks';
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
import { UserMenu } from './UserMenu';

interface Page {
  id: string;
  label: string;
  icon: Icon;
  component: ComponentType;
  /** Shown only to roles with this permission */
  permission: Permission;
  /** Uses the full width for a log, editors and tables */
  full?: boolean;
}

const PAGES: Page[] = [
  { id: 'overview', label: 'Overview', icon: OverviewIcon, component: Overview, permission: 'view' },
  { id: 'console', label: 'Console', icon: ConsoleIcon, component: Console, permission: 'view', full: true },
  { id: 'players', label: 'Players', icon: UsersIcon, component: Players, permission: 'players', full: true },
  { id: 'mods', label: 'Mods', icon: ModsIcon, component: Mods, permission: 'config' },
  { id: 'config', label: 'Config', icon: ConfigIcon, component: Config, permission: 'config', full: true },
  { id: 'backups', label: 'Backups', icon: BackupsIcon, component: Backups, permission: 'data' },
  { id: 'export-import', label: 'Export / Import', icon: TransferIcon, component: ExportImport, permission: 'data' },
];

export function App() {
  const [session, setSession] = useState<Session>();
  /** The session ended while something was unsaved: the login shows over the page, which stays. */
  const [relogin, setRelogin] = useState(false);
  /** Who was signed in last, for the page that stays behind the login */
  const lastUser = useRef<SessionUser | null>(null);
  useEffect(() => {
    if (session?.user) lastUser.current = session.user;
  }, [session]);

  const reload = useCallback(
    () =>
      api.session().then(setSession, () =>
        setSession((current) => ({ setupRequired: false, builtInOwner: false, ...current, user: null })),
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
  // With UI_PASSWORD the built-in owner signs in first; without it the wizard starts by creating the owner.
  if (session.setupRequired && (session.user || !session.builtInOwner)) {
    return (
      <Setup
        askOwner={!session.builtInOwner}
        onDone={() => {
          window.location.hash = '#/overview';
          void reload();
        }}
      />
    );
  }
  const user = session.user ?? (relogin ? lastUser.current : null);
  if (!user) {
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
    <UserContext.Provider value={user}>
      <Shell
        signedOut={!session.user}
        onLogin={() => {
          setRelogin(false);
          void reload();
        }}
        onLogout={() => {
          setRelogin(false);
          setSession({ ...session, user: null });
        }}
      />
    </UserContext.Provider>
  );
}

function LoginForm({ onLogin }: { onLogin: () => void }) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const { run, pending } = useAction();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await run(() => api.login({ name: name.trim(), password }))) onLogin();
  };

  return (
    <form className="stack" onSubmit={submit}>
      <Field label="Name">
        <input autoFocus data-autofocus autoComplete="username" value={name} onChange={(event) => setName(event.target.value)} />
      </Field>
      <Field label="Password">
        <input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} />
      </Field>
      <Button type="submit" variant="primary" disabled={pending || !name.trim() || !password}>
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
    <StatusContext.Provider value={statusStore}>
      <ConfigProvider>
        <ShellLayout onSignOut={() => void signOut()} onSignedOut={onLogout} />
        {signedOut && (
          // Signing in is the only way on; Escape and a click outside do nothing.
          <Dialog title="Signed out" onClose={() => {}}>
            <p className="dialog-message">Sign in again to keep your unsaved changes.</p>
            <LoginForm onLogin={onLogin} />
          </Dialog>
        )}
      </ConfigProvider>
    </StatusContext.Provider>
  );
}

function ShellLayout({ onSignOut, onSignedOut }: { onSignOut: () => void; onSignedOut: () => void }) {
  const route = useRoute();
  const { role } = useUser();
  const pages = PAGES.filter((candidate) => can(role, candidate.permission));
  const requested = PAGES.find((candidate) => candidate.id === route[0]);
  const page = requested ?? PAGES[0]!;
  const allowed = pages.includes(page);
  const serverName = useStatusOf(({ status }) => status?.name);

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <strong>DayZ Server Manager</strong>
          <span>{serverName ?? ' '}</span>
        </div>
        <nav aria-label="Main">
          {pages.map((candidate) => (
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
        <UserMenu onSignOut={onSignOut} onSignedOut={onSignedOut} />
      </aside>
      <main>
        <header className="app-header">
          <h1>{page.label}</h1>
          <ServerControls />
        </header>
        <StatusAnnouncer />
        <div className={`page ${page.full ? 'full' : ''}`}>
          {/* A new route starts without the failure of the last one. */}
          <ErrorBoundary key={route.join('/')}>{allowed ? <PageContent page={page} /> : <NotAllowed />}</ErrorBoundary>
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
