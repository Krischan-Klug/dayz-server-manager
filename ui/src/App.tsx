import { memo, useCallback, useEffect, useRef, useState, type ComponentType, type FormEvent } from 'react';
import { can, type Permission } from '../../src/shared/roles';
import type { Session, SessionUser } from '../../src/shared/types';
import { api, UNAUTHORIZED_EVENT } from './api';
import { useAction } from './async';
import { Banner, Button, ErrorBoundary, Field, NotAllowed } from './components';
import { Dialog, useConfirmDiscard } from './dialog';
import { BackupsIcon, BeansIcon, ConfigIcon, ConsoleIcon, ModsIcon, OverviewIcon, UsersIcon, type Icon } from './icons';
import { Drawer, MenuButton } from './MainMenu';
import { guardLeaving, hasUnsaved, useRoute } from './navigation';
import { Backups } from './pages/Backups';
import { Config } from './pages/Config';
import { Console } from './pages/Console';
import { Mods } from './pages/Mods';
import { Overview } from './pages/Overview';
import { Players } from './pages/Players';
import { ServerBrief, ServerControls, StatusAnnouncer } from './ServerControls';
import { ConfigProvider, UserContext, useUser } from './session';
import { Setup } from './Setup';
import { StatusContext, StatusStore, useStatusOf } from './status';
import { ChangePassword, UserMenu } from './UserMenu';
import { useNarrow } from './viewport';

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
];

/** Waits this long before asking a manager that did not answer again. */
const RETRY_MS = 3000;

export function App() {
  const [session, setSession] = useState<Session>();
  /** Session requests that failed in a row; the last session known stays meanwhile */
  const [failures, setFailures] = useState(0);
  /** The session ended while something was unsaved: the login shows over the page, which stays. */
  const [relogin, setRelogin] = useState(false);
  /** Who was signed in last, for the page that stays behind the login */
  const lastUser = useRef<SessionUser | null>(null);
  useEffect(() => {
    if (session?.user) lastUser.current = session.user;
  }, [session]);

  // The session request is public: a failure means the manager does not answer, not a lost login.
  const reload = useCallback(
    () =>
      api.session().then(
        (next) => {
          setSession(next);
          setFailures(0);
        },
        () => setFailures((count) => count + 1),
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

  useEffect(() => {
    if (failures === 0) return;
    const timer = setTimeout(() => void reload(), RETRY_MS);
    return () => clearTimeout(timer);
  }, [failures, reload]);

  if (!session) return failures > 0 ? <Unreachable onRetry={() => void reload()} /> : null;
  // With UI_PASSWORD the built-in owner signs in first; without it the wizard starts by creating the owner.
  if (session.setupRequired && (session.user || !session.builtInOwner)) {
    return (
      <Setup
        askOwner={!session.builtInOwner}
        onDone={(page) => {
          window.location.hash = page;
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
        version={session.version}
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

/** In place of the app while the manager has never answered; it is asked again on its own. */
function Unreachable({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="center">
      <div className="card login">
        <h1>DayZ Server Manager</h1>
        <Banner kind="error">The manager does not answer. Trying again …</Banner>
        <Button onClick={onRetry}>Retry now</Button>
      </div>
    </div>
  );
}

/** Name and password; a failure shows in the form, as it may sit in a modal dialog that a toast would be behind. */
function LoginForm({ onLogin }: { onLogin: () => void }) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const { run, pending, error } = useAction({ inline: true });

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
      {error && <Banner kind="error">{error}</Banner>}
      <Button type="submit" variant="primary" disabled={pending || !name.trim() || !password}>
        Sign in
      </Button>
    </form>
  );
}

interface ShellProps {
  /** The manager's version */
  version: string;
  /** The session ended; the page stays behind the login so unsaved changes survive */
  signedOut: boolean;
  onLogin: () => void;
  onLogout: () => void;
}

function Shell({ version, signedOut, onLogin, onLogout }: ShellProps) {
  const [statusStore] = useState(() => new StatusStore());
  const confirmDiscard = useConfirmDiscard();
  const { run } = useAction();

  useEffect(() => (signedOut ? undefined : statusStore.start()), [statusStore, signedOut]);
  useEffect(() => guardLeaving(confirmDiscard), [confirmDiscard]);

  // Signed out only once the manager ended the session; a failure stays signed in, with its toast.
  const signOut = async () => {
    if ((await confirmDiscard()) && (await run(api.logout))) onLogout();
  };

  return (
    <StatusContext.Provider value={statusStore}>
      <ConfigProvider>
        <ShellLayout version={version} onSignOut={() => void signOut()} onSignedOut={onLogout} />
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

/**
 * The frame of every page: the sidebar and a header with the server's controls. In a narrow window
 * the sidebar is a menu behind a button in the header, and the controls are in that menu.
 */
function ShellLayout({ version, onSignOut, onSignedOut }: { version: string; onSignOut: () => void; onSignedOut: () => void }) {
  const route = useRoute();
  const { role } = useUser();
  const narrow = useNarrow();
  const [menuOpen, setMenuOpen] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const pages = PAGES.filter((candidate) => can(role, candidate.permission));
  const requested = PAGES.find((candidate) => candidate.id === route[0]);
  const page = requested ?? PAGES[0]!;
  const allowed = pages.includes(page);
  const serverName = useStatusOf(({ status }) => status?.name);

  // A menu left open does not come back when the window gets narrow again.
  useEffect(() => {
    if (!narrow) closeMenu();
  }, [narrow, closeMenu]);

  const sidebar = (
    <>
      <div className="brand">
        <div className="brand-mark">
          <BeansIcon />
          <strong>
            DayZ
            <br />
            Server Manager
          </strong>
        </div>
        <span className="brand-server">{serverName ?? ' '}</span>
      </div>
      <nav aria-label="Main">
        {pages.map((candidate) => (
          <a
            key={candidate.id}
            href={`#/${candidate.id}`}
            className={candidate === page ? 'active' : ''}
            aria-current={candidate === page ? 'page' : undefined}
            onClick={closeMenu}
          >
            <candidate.icon />
            {candidate.label}
          </a>
        ))}
      </nav>
      {narrow && <ServerControls />}
      <div className="sidebar-foot">
        <UserMenu onChangePassword={() => setChangingPassword(true)} onSignOut={onSignOut} onSignedOut={onSignedOut} />
        <span className="app-version">Version {version}</span>
      </div>
    </>
  );

  return (
    <div className="shell">
      {narrow ? (
        <Drawer open={menuOpen} onClose={closeMenu}>
          {sidebar}
        </Drawer>
      ) : (
        <aside className="sidebar">{sidebar}</aside>
      )}
      <main>
        <header className="app-header">
          <h1>{page.label}</h1>
          {narrow ? <ServerBrief /> : <ServerControls />}
          {narrow && <MenuButton open={menuOpen} onOpen={() => setMenuOpen(true)} />}
        </header>
        <StatusAnnouncer />
        <div className={`page ${page.full ? 'full' : ''}`}>
          {/* A new route starts without the failure of the last one. */}
          <ErrorBoundary key={route.join('/')}>{allowed ? <PageContent page={page} /> : <NotAllowed />}</ErrorBoundary>
        </div>
      </main>
      {/* Outside the sidebar, which is rebuilt when the window crosses the narrow width. */}
      {changingPassword && <ChangePassword onClose={() => setChangingPassword(false)} />}
    </div>
  );
}

/** Renders again only when the page changes, or for the status and config it reads itself. */
const PageContent = memo(function PageContent({ page }: { page: Page }) {
  const Component = page.component;
  return <Component />;
});
