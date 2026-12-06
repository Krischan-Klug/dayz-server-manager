# Users and roles

Everyone signs in with a name and a password, and each user has one role. The manager enforces the
roles on every request; the UI shows only what the role may do.

## Roles

Each role may do everything the role before it may. The table is `PERMISSIONS` in
`src/shared/roles.ts`, shared by the manager and the UI; the permission names are the access levels
of the [API](reference.md#api).

| Permission | Least role | Covers |
| --- | --- | --- |
| `view` | Moderator | Overview, live log, log files and performance |
| `players` | Moderator | The Players page: messages, kicks, bans and unbans, whitelist and its switch, priority queue |
| `server` | Admin | Start, stop, restart, plan and cancel restarts, updates, RCon commands |
| `config` | Admin | Mods, every Config section but Access & permissions, hooks, config and economy files |
| `data` | Admin | Backups, wipes, export and import, crash reports |
| `accounts` | Owner | Config → Access & permissions → Accounts: Steam account, Steam Web API key, in-game admin password |
| `users` | Owner | Config → Access & permissions → Users |

## The first owner

- **With `UI_PASSWORD` set** there is a built-in owner named `owner` whose password is that
  variable, at least 10 characters (the manager does not start with a shorter one). It is not
  stored, cannot be changed or removed in the UI, and exists besides the stored users; no stored
  user can take the name. It signs in before the setup wizard.
- **Without `UI_PASSWORD`**, the setup wizard creates the first owner. It first asks for the
  **setup code**, which the manager prints to its log when it starts and again whenever the wizard
  is opened: `docker compose logs manager` shows it. So only someone who can read the manager's log
  can do the setup. Wrong codes count toward the limit of 20 setup attempts in five minutes; once
  the setup is done, the code is gone.

Changing `UI_PASSWORD` signs every user out.

**Lost access**: set `UI_PASSWORD`, recreate the manager container (`docker compose up -d`) and sign
in as `owner`. Before removing `UI_PASSWORD` again, make sure a stored user is owner.

## Users and sessions

- Names are 3 to 32 characters: letters, digits, `.`, `_` and `-`, compared ignoring case and kept
  in lowercase. Passwords are at least 10 characters.
- There is always an owner: the last one cannot be demoted or removed, and nobody can demote or
  remove themselves.
- A new password or role, and removing a user, ends that user's sessions in every browser, an
  open live log included. Your own password you change with the current one (user menu → Change
  password), which keeps the current browser signed in; the users list does not reset it. Each
  user has a random session id that every session cookie carries; these changes replace it. A user created later under the
  name of a removed one gets a new id, so the removed user's cookies never work for it.
- A session lasts 30 days. **Sign out** removes the cookie from this browser only; a copy of it
  elsewhere stays valid until it expires. **Sign out everywhere** ends every session of the user.

## Audit

Every event that a request causes names its user: in the Activity card next to the event, and in
hooks as `data.by` and a "By" field in Discord. What the manager does on its own (scheduled restarts,
crash recovery, update checks) names nobody.

Every other change a user makes through the manager is a `changed` event: one sentence that says
what changed but never a value (no setting, password, key or hook URL). It covers instance settings
and content (mods, mission, `serverDZ.cfg`), config and economy files, RCon commands, planned and
cancelled restarts, restarts for updates, uploaded and deleted backups, created and deleted config
packages, whitelist and priority queue, hooks, users, your own password, accounts and the first-run
setup (which accounts were set, never their values). An RCon command is kept on one
line, cut to 100 characters, with IPv4 addresses replaced by `<address>`; a `#login` or a command mentioning a password keeps only its first
word. A save that changes nothing records nothing. The sentences are built in
`src/http/changes.ts` and the routes.

Not recorded: sign-ins and sign-outs, messages to players, staging or discarding a config package
and hook tests.
