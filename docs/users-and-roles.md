# Users and roles

Everyone signs in to the manager with a name and a password, and each user has one role that
decides what they may do. This page covers the roles, the built-in owner, managing users under
Config → Users, your own password and sessions, and how actions are attributed to users.

## Roles

Each role may do everything the role before it may.

| Role | May |
| --- | --- |
| Moderator | Overview, live log, log files and performance. Everything on the Players page: messages to one player or to everyone, kicks, bans and unbans, the whitelist and its switch, the priority queue. No RCon commands, no start or stop. |
| Admin | Also start, stop and restart the server, plan and cancel restarts, updates and RCon commands; mods, every Config section but Accounts and Users, hooks and config files; backups, wipes, export and import, crash reports. |
| Owner | Also Config → Accounts (Steam account, Steam Web API key, in-game admin password) and Config → Users. |

The manager enforces the roles on every request, and the UI shows only what the role may do.

## The first owner

- **With `UI_PASSWORD` set** there is a built-in owner named `owner` whose password is that
  variable. It is not stored, cannot be changed or removed in the UI, and exists besides the
  stored users. The name `owner` is reserved for it. It signs in before the setup wizard.
- **Without `UI_PASSWORD`**, the setup wizard's first step creates the first owner. Until then
  anyone who reaches the UI can do that, so set `UI_PASSWORD` before the first start on a server
  that is reachable from the internet.

Changing `UI_PASSWORD` signs every user out.

## Manage users

Config → Users, for owners, lists the users with role, when they were created and when they last
signed in.

- **Add user**: name, role and an initial password.
- **Role**: change it in the list.
- **Reset password**: sets a new password for a user.
- **Remove**: deletes a user, who is signed out at once.

Rules:

- Names are 3 to 32 characters: letters, digits, `.`, `_` and `-`. They are compared ignoring
  case and kept in lowercase.
- Passwords are at least 10 characters.
- There is always an owner: the last one cannot be demoted or removed, and nobody can demote or
  remove themselves.
- A new password or role, and removing a user, ends that user's sessions in every browser.

## Your own account

The user menu in the header has:

- **Change password**: needs the current password. Other browsers are signed out; this one stays
  signed in. Not available to the built-in owner, whose password is `UI_PASSWORD`.
- **Sign out everywhere**: ends your own sessions in every browser, this one included.

A session lasts 30 days.

## Lost access

Set `UI_PASSWORD`, recreate the manager container (`docker compose up -d`) and sign in as
`owner`. Before removing `UI_PASSWORD` again, make sure a stored user is owner.

## Audit

Every event a request causes names its user: in the Activity card on the Overview as "· by name", and
in the [hooks](hooks.md) as `data.by` and as a "By" field in Discord. What the manager does on its
own, such as scheduled restarts, crash recovery and update checks, names nobody. A restart
planned with a countdown is carried out by the restart coordinator and also names nobody; planning
and cancelling it are recorded with the user.

Changes made through the manager are recorded as well: settings, mods, config and economy files,
RCon commands, backups and config packages, whitelist and priority queue, hooks, users and
accounts, each as a `changed` event that says what changed but never a value. The full list is
under [Architecture](architecture.md#events). Sign-ins are not recorded.

## Reference: roles in code

The table above is `PERMISSIONS` in `src/shared/roles.ts`, shared by the manager and the UI:

| Permission | Least role | Covers |
| --- | --- | --- |
| `view` | moderator | Overview, live log, log files and performance |
| `players` | moderator | Players: messages, kicks, bans, whitelist and priority queue |
| `server` | admin | Start, stop, restart, updates and RCon commands |
| `config` | admin | Mods, config, hooks and config files |
| `data` | admin | Backups, wipes, export and import, crash reports |
| `accounts` | owner | Accounts: Steam login, Steam Web API key, in-game admin password |
| `users` | owner | Users |

Every `/api` route declares who may use it: `public`, `session` (any signed-in user), `setup`
(anyone while the first-run setup is open, afterwards the accounts permission) or one of the
permissions above. The manager refuses to start with a route that declares nothing. A request
without a valid session is answered with `401`, one the role does not allow with `403`.

## Reference: session and user API

| Route | Access | Purpose |
| --- | --- | --- |
| `GET /api/session` | public | `{ user: { name, role, builtIn } \| null, setupRequired, builtInOwner }` |
| `POST /api/login` | public | `{ name, password }`; sets the session cookie. |
| `POST /api/logout` | session | Ends this session. |
| `POST /api/logout/all` | session | Ends all of the caller's sessions. |
| `PUT /api/account/password` | session | `{ current, next }`; not for the built-in owner. |
| `GET /api/users` | users | The users. |
| `POST /api/users` | users | `{ name, role, password }`. |
| `PUT /api/users/<name>` | users | `{ role }` and/or `{ password }`. |
| `DELETE /api/users/<name>` | users | Removes a user. |

Each `/api/users` route answers with the whole list.
