# Development

How the code is organised, how to run it, and the rules it keeps. How the parts work together at
runtime is in [Architecture](architecture.md), the API in the [reference](reference.md).

## Commands

Node 24 or newer.

```sh
npm install
npm test            # Vitest: backend, runner, shared code and the UI's pure logic
npm run typecheck   # backend, UI and runner
npm run dev         # UI with hot reload against the running manager container
npm run build       # backend to dist/, UI to dist/ui
```

`npm run dev` serves the UI with Vite and forwards `/api` to `http://127.0.0.1:8080`, so start the
instance first with `docker compose up -d --build`. Run the tests from a shell with GNU tar (Git
Bash on Windows); the archive tests need it. CI (`.github/workflows/ci.yml`) runs `npm ci`, the
type check, the tests and the build on Ubuntu for every push and pull request, including the tests
that are skipped on Windows, and builds both images. Dependabot (`.github/dependabot.yml`) proposes
updates of the npm packages, the Node base images and the GitHub Actions every week. It stays within
the Node major version: a new major changes both Dockerfiles, `node-version` in the CI workflow,
`engines` and `@types/node` together, and only even versions get long-term support.

Tests sit next to the code they test; `src/http/app.test.ts` drives the whole API. Everything in
it that stops and starts the game (server actions, backups, restores, wipes, config package
imports) runs the real controller and restart coordinator on an in-memory runner, so those tests
see the HTTP answer, the files on disk, the recorded events and whether the game runs afterwards.
Shared helpers are in `src/testing.ts` (not part of the build): temp folders that are removed
after the test file, file helpers, the in-memory runner (`FakeRunner`) and `StoppedGame`, a
stand-in for the stopped game that has no rule of its own. The rule of `whileStopped` (when the
game is started again after the work, for a restart also when it was down) is tested once, with
the controller in `src/server/server.test.ts`; the backup and config package tests check what the
work itself does and when it declares its first change. Tests wait for what they expect, never for a fixed time:
they inject clocks and timings, use Vitest's fake timers, or count what the code under test did.
Output a test does not check is silenced. The UI's tests share `ui/src/testing.ts`.

## Layout

| Path | Contents |
| --- | --- |
| `src/main.ts` | Entry point of the manager: TypeScript on Node with Fastify. |
| `src/http/` | Routes, access control, sessions, security headers, `changed` sentences. |
| `src/shared/` | Shared by backend and UI: the API types (`types.ts`), events (`events.ts`), hooks (`hooks.ts`), roles (`roles.ts`), text formatting (`format.ts`), the bounds of numbers the API and the UI's inputs share (`limits.ts`), the mod title, load order rule and mod list comparison (`mods.ts`), the patterns of player ids (`players.ts`), message and `serverDZ.cfg` helpers. |
| `src/config/` | Config schema (`schema.ts`), defaults, the store for `instance.yaml` and `content.yaml`, the config files. |
| `src/maintenance/` | The restart coordinator: schedule, update checks and the plan. |
| `src/server/` | Server controller, runner client, RCon, mod installation, `serverDZ.cfg`. `downtime.ts` is the contract for work that needs the game stopped, which the controller carries out and backups, config packages and restarts use. `layout.ts` is the one place that knows how the game lays out its server folder: mission and profile folders, which mission folders are world state (every `storage_*`), the player lists, and which files are logs, dumps or native code. |
| `src/players/`, `src/hooks/`, `src/economy/`, `src/checks/`, `src/steam/` | Players and bans, outgoing hooks, economy files, config check, SteamCMD and Workshop API. |
| `src/events.ts` | The one event source for history, log and hooks. |
| `src/accounts.ts`, `src/users.ts`, `src/passwords.ts`, `src/secrets.ts` | The accounts in `secrets.json`, the users in `users.json`, the hashing of their passwords, and reading, writing and comparing secrets. |
| `src/process.ts`, `src/every.ts`, `src/paths.ts`, `src/atomic.ts` | Helpers with one job each: running a command with everything it starts (SteamCMD and `tar`), a task every N ms that never overlaps itself and can be stopped, walking a folder and resolving a path inside it, atomic writes and the name of their temporary files. |
| `src/logfiles.ts` | The game's logs and dumps: the list, reading the end of a file, and which were written during the current run (crash reports and the admin log reader ask here). |
| `ui/` | React with Vite; pages in `ui/src/pages/`. `async.tsx` loads data and runs actions with toasts, `status.tsx` holds the polled server status, `session.tsx` the signed-in user and the shared config. |
| `runner/` | `runner.mjs`, one dependency-free JavaScript file with JSDoc types, and its own Dockerfile. Covered by `npm test` and `npm run typecheck`. |
| `Dockerfile`, `compose.yaml` | The manager image and the instance. |
| `CHANGELOG.md` | What changed in each release, with upgrade notes. |

## Rules

- Every planned restart goes through `src/maintenance/`; every event through `src/events.ts`;
  every text into the game through the announcer (`src/players/announcer.ts`).
- An operation by hand is checked by its route first and refused while nothing has changed; only
  then it begins through `maintenance.manual` and is answered with `202` by the one helper for
  that in `src/http/app.ts`. What only the
  running operation finds out (nothing to back up yet, a server container that does not answer)
  is its outcome, not a refusal.
- `content.yaml` and `instance.yaml` are read and written by the config store only.
- Every `/api` route declares its access level with `allow(...)` from `src/http/access.ts`; the
  manager refuses to start otherwise.
- The mission folder and `profiles/` on the server are the only truth; the manager keeps no copy.
- No IP addresses are stored or logged.
- The images contain no server content.
- Everything is English: UI, messages, code, comments, docs. New dependencies only with a good
  reason.
- Request bodies are parsed with a zod schema declared next to the routes; where the API has a
  type for the body in `src/shared/`, the schema states it with `satisfies z.ZodType<Type>`.
- Docs live in `docs/`, each fact in one place; keep them true when the behaviour changes.

## Releases

The version is in `package.json`; the UI shows it, and config packages record it. `compose.yaml`
repeats it as the `VERSION` build argument for the manager image's label
(`org.opencontainers.image.version`), since Compose cannot read `package.json`; CI fails when the
two differ. The runner image has no version label on purpose: a new label is a new image, and a
new runner image restarts the game.

A release:

1. Move the changes under `Unreleased` in `CHANGELOG.md` to a section with the new version and
   date, with upgrade notes where a user has to do something.
2. Set the version in `package.json` (`npm version <x.y.z> --no-git-tag-version`, which also
   updates `package-lock.json`) and in `compose.yaml`.
3. Commit, tag `v<x.y.z>`, push the tag and publish a GitHub release with the changelog section.

## Glossary

- **Instance**: one installation with its three volumes; `instance.yaml` holds what differs between instances, the **instance settings**.
- **Content**: what the server is (mission, mods, `serverDZ.cfg` entries), kept in `content.yaml`; a **config package** carries it to another instance.
- **`serverDZ.cfg` entries**: the `settings` of the content. **Game settings** is only the name of a Config card that shows parts of the instance settings and of the content.
- **Package list**: the config packages an instance keeps. **Staging** a package shows what it would change; **importing** takes the staged package over (route `/api/packages/staged/import`, event `imported`).
- **Secret**: a value that gives access (a password, key or token, a hook's signing secret); never in an API answer or the log. The **secrets volume** (`/secrets`) holds the manager's files of them.
- **Accounts**: the Steam account, the Steam Web API key and the in-game admin password, kept in `secrets.json` by the `AccountStore`; not the users of the manager.
- **Session**: a signed-in browser of a user, under `/api/session`, the own password included.
- **Runner**: `runner/runner.mjs`, which owns the game process, and its client `src/server/runner.ts`.
- **`server` container**: the compose service the runner runs in; **`manager` container**: the UI and API.
- **Event**: something that happened; the **history** keeps them, the **Activity** card shows it. What runs right now is the `operation`, one sentence; the step it is at is its `progress`.
- **Signal**: an event only hooks get (`SIGNAL_TYPES`). A **hook event** (`HookEvent`) is anything a hook sends: an event of the history, a signal or a test.
- **`at`**: the time of anything that happened, in every type (events, log lines, deliveries, exits).
- **Clean stop** (`cleanStop`): the game last ended on its own, with an exit code, not killed or crashed.
- **Live log**: the manager's, SteamCMD's and the game's lines the manager keeps in memory (`LogBus.retained()`) and streams to Console → Live; not the history.

## Environment of the manager process

Besides the variables in [Getting started](getting-started.md#settings-in-env), the manager reads
these, which `compose.yaml` leaves at their defaults. They help when running it outside the
containers.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` | Port of the UI and API. |
| `DATA_DIR` | `/data` | The data volume. |
| `SECRETS_DIR` | `/secrets` | The secrets volume. |
| `STEAM_DIR` | `/steam` | The Steam volume: SteamCMD and its home folder. |
| `RUNNER_URL` | `http://server:8090` | The runner in the `server` container. |
