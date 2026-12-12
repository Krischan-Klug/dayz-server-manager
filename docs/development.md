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
type check, the tests and the build on Ubuntu for every push to `main`, every tag and every pull
request, including the tests that are skipped on Windows, and builds both images. Dependabot
(`.github/dependabot.yml`) proposes updates of the npm packages and the GitHub Actions every week.
The manager's base image is a floating tag (`node:24-bookworm-slim`), and its build pulls the
newest image every time (`pull: true` in `compose.yaml`). The runner's is pinned by digest in
`runner/Dockerfile`, since a new runner image restarts the game and some hosts (Coolify) always
build with `--pull`; update that digest on purpose, now and then, with a planned restart. A new
Node major is a decision, not an update: it changes both Dockerfiles, `node-version` in the CI workflow, `engines` and `@types/node`
together, and only even versions get long-term support.

Tests sit next to the code they test. The API is tested per topic beside its routes
(`src/http/<topic>.test.ts`); `src/http/app.test.ts` keeps what concerns the API as a whole: route
registration and access levels, the UI client against the registered routes, the audit trail and
the hooks every request passes (CSRF, headers, body limits). All of them build the manager with
one harness, `src/http/testing.ts`: `manager()` and `setUp()` around a stand-in game, `liveSetUp()`
around the real controller and restart coordinator on an in-memory runner for everything that
stops and starts the game (server actions, backups, restores, wipes, config package imports), so
those tests see the HTTP answer, the files on disk, the recorded events and whether the game runs
afterwards. Shared helpers are in `src/testing.ts`: temp folders that are removed after the test
file, file helpers, the in-memory runner (`FakeRunner`), `StoppedGame`, a stand-in for the stopped
game that has no rule of its own, and `CHEAP_PASSWORDS`, a low scrypt cost the tests give
`UserStore` (hashes record their cost, so verifying is unchanged). Neither helper file is part of
the build. The rule of `whileStopped` (when the
game is started again after the work, for a restart also when it was down) is tested once, with
the controller in `src/server/server.test.ts`; the backup and config package tests check what the
work itself does and when it declares its first change. Tests wait for what they expect, never for a fixed time:
they inject clocks and timings, use Vitest's fake timers, or count what the code under test did.
Output a test does not check is silenced. The UI's tests share `ui/src/testing.ts`.

## Layout

Every file and folder at the top of `src/` and `ui/src/`; tests sit next to the code they test and
are not listed.

| Path | Contents |
| --- | --- |
| `src/main.ts` | Entry point of the manager: builds every part and starts the HTTP server and the loops. |
| `src/http/` | The API on Fastify. `app.ts` only assembles: security headers (`security.ts`), access control (`access.ts`, sessions and logins in `auth.ts`), error answers, the route modules and the UI. Each route module holds the routes of one subject (`session.ts`, `users.ts`, `server.ts`, `monitoring.ts`, `hooks.ts`, `players.ts`, `chat.ts`, `config.ts`, `files.ts`, `economy.ts`, `data.ts`) and has the one signature of `routes.ts`, which also holds what more than one of them uses; `changes.ts` writes the `changed` sentences. |
| `src/shared/` | Shared by backend and UI, and the only part of the manager the UI imports: the API types and the plain config types (`types.ts`), the config defaults (`defaults.ts`), events (`events.ts`), hooks (`hooks.ts`), roles (`roles.ts`), text formatting (`format.ts`), the bounds of numbers the API and the UI's inputs share (`limits.ts`), the mod title, load order rule and mod list comparison (`mods.ts`), the patterns of player ids (`players.ts`), values, conditions and colours of mod settings (`modSettings.ts`), message, restart, mission, progress and `serverDZ.cfg` helpers. |
| `src/config/` | The zod schemas of the config (`schema.ts`), the store for `instance.yaml` and `content.yaml`, and the config files of the mission folder and `profiles/` (`files.ts`). |
| `src/data/` | The data area: the archive folder (`archives.ts`) with GNU tar and a reader that checks every entry before tar unpacks (`tar.ts`), world backups (`backups.ts`), config packages (`packages.ts`) and the world state of a mission (`world.ts`). |
| `src/server/` | Server controller, runner client, RCon, mod installation, `serverDZ.cfg`. `downtime.ts` is the contract for work that needs the game stopped, which the controller carries out and backups, config packages and restarts use. `layout.ts` is the one place that knows how the game lays out its server folder: mission and profile folders, which mission folders are world state (every `storage_*`), the stock missions, the player lists, and which files are logs, dumps, native code or the game's own in `profiles/`. |
| `src/maintenance/` | The restart coordinator: schedule, update checks and the plan. |
| `src/players/` | Players: who is online, known players, bans, whitelist and priority queue, the announcer, scheduled messages and the two readers of the admin log: kills and chat. |
| `src/hooks/` | Outgoing hooks: their store, the dispatcher, a queue per hook and what they send. |
| `src/economy/` | The economy files `cfgeconomycore.xml` registers, and the loot types of the types files (`loot.ts`: reading them and rewriting only the edited `<type>` elements). |
| `src/modules/` | The [mod modules](mod-modules.md), one folder each (`expansion/`, `cot/`, `bbp/`), and what they share: the refusal while a module's mod is not in the mod list and the one way to change a mod's files (`module.ts`), settings pages over a mod's JSON files (`settings.ts`: reading, completing with what no field declares, checking a save; `fields.ts`: kinds and checks) with in-place edits that keep every other byte (`jsonedit.ts`), Expansion's pages from its catalogue (`expansion/declare.ts`). Each folder exports its `ModuleDefinition` (settings, routes, chat format); `registry.ts` lists them and is the only part the core imports: `src/http/app.ts` registers its routes, `src/http/chat.ts` takes its chat formats. |
| `src/checks/` | The config check and the syntax check of XML and JSON files. |
| `src/steam/` | SteamCMD, its progress lines and manifests, and the Workshop API. |
| `src/events.ts` | The one event source for history, log and hooks. |
| `src/logs.ts` | The live log: the manager's, SteamCMD's and the game's lines in memory, with subscribers. |
| `src/logfiles.ts` | The game's logs and dumps: the list, reading the end of a file, and which were written during the current run (crash reports and the admin log readers ask here). |
| `src/crashes.ts` | Crash reports, one Markdown file per unexpected exit of the game. |
| `src/metrics.ts` | The server's load over time and the disk space of the data volume. |
| `src/env.ts` | The environment of the manager process: ports, folders, switches and the secrets it shares with the runner. |
| `src/accounts.ts`, `src/users.ts`, `src/passwords.ts`, `src/secrets.ts` | The accounts in `secrets.json`, the users in `users.json`, the hashing of their passwords, and reading, writing and comparing secrets. |
| `src/actor.ts` | The user on whose behalf work runs, through every await and timer it starts. |
| `src/errors.ts` | `HttpError`, an error whose message the API may show. |
| `src/fetch.ts` | The part of `fetch` the outgoing requests use (Steam's Web API, hooks), for tests to answer in its place. |
| `src/jsonlines.ts` | A JSON lines file of a bounded set of entries, such as the history. |
| `src/process.ts`, `src/every.ts`, `src/paths.ts`, `src/atomic.ts` | Helpers with one job each: running a command with everything it starts (SteamCMD and `tar`), a task every N ms that never overlaps itself and can be stopped, walking a folder and resolving a path inside it, atomic writes and the name of their temporary files. |
| `src/testing.ts` | Helpers of the backend's tests, not part of the build. |
| `src/imports.test.ts` | Holds the import rule of `src/shared/` and the UI, see below. |
| `ui/src/main.tsx`, `ui/src/App.tsx` | Entry point of the UI and its frame: sidebar, header and the page of the route. In a narrow window (`viewport.ts`, up to 900 px) the sidebar is a menu behind a button that also shows the server's state (`MainMenu.tsx`), the server's controls are in that menu, and the sections of a page are a row of tabs. |
| `ui/src/pages/` | One file per page, its cards and dialogs in a folder of the same name, and the page's own stylesheet next to it (`Mods.css`). Config has one file per section, named like its entry in the navigation (`Access.tsx` shows the cards of `Users.tsx` and `Accounts.tsx`, `BackupsAndLogs.tsx` the log sections of `Logging.tsx`); the config forms share `config/form.ts`, `config/SettingsForm.tsx` and `config/EditorConflict.tsx`; the sections of the mod modules come from `config/mods/modules.tsx` (one entry per module, its own pages in `config/mods/<id>/`), show only while their module is active, and each is a `config/mods/ModTab.tsx` (pages, search, save; fields in `ModFields.tsx`, the unsaved changes in `draft.ts`); `config/packageChanges.ts` groups the files of an import preview. |
| `ui/src/api.ts` | The client of the API: one function per request. |
| `ui/src/async.tsx` | Loading data and running actions, with toasts. |
| `ui/src/status.tsx`, `ui/src/ServerStatus.tsx` | The polled server status, and the operations that need the server stopped; the state in words, as the header and the Overview show it. |
| `ui/src/session.tsx` | The signed-in user and the shared config, which every config form saves through. |
| `ui/src/router.ts`, `ui/src/navigation.tsx`, `ui/src/sections.tsx` | The hash routing with its guard for unsaved changes, its connection to the browser, and pages of sections. |
| `ui/src/Setup.tsx` | The first-run setup wizard. |
| `ui/src/ServerControls.tsx` | The server state and its actions in the header of every page. |
| `ui/src/UserMenu.tsx` | The signed-in user's menu: own password and sessions. |
| `ui/src/components.tsx`, `ui/src/dialog.tsx`, `ui/src/icons.tsx` | The UI's building blocks (the kit: it imports neither the session nor the navigation), its dialogs (`Dialog`, `FormDialog`, `CompareDialog`, confirm and prompt) and its icons. |
| `ui/src/Chart.tsx` | The line charts of the Performance card, with their stylesheet. |
| `ui/src/CodeEditor.tsx`, `ui/src/CompareView.tsx`, `ui/src/codemirror.ts` | The code editor, the side-by-side comparison of two versions of a file, and their syntax highlighting (CodeMirror). |
| `ui/src/format.ts` | Sizes, times and durations in the browser's locale and time zone. |
| `ui/src/launch.ts` | Reading and switching single launch arguments in the instance's list. |
| `ui/src/styles.css` | The shared stylesheet: tokens, the frame of the app and the kit. |
| `ui/src/testing.ts` | Helpers of the UI's tests. |
| `runner/` | `runner.mjs`, one dependency-free JavaScript file with JSDoc types, and its own Dockerfile. Covered by `npm test` and `npm run typecheck`. |
| `Dockerfile`, `compose.yaml` | The manager image and the instance. |
| `CHANGELOG.md` | What changed in each release, with upgrade notes. |

## Rules

- Every planned restart goes through `src/maintenance/`; every event through `src/events.ts`;
  every text into the game through the announcer (`src/players/announcer.ts`).
- An operation by hand is checked by its route first and refused while nothing has changed; only
  then it begins through `maintenance.manual` and is answered with `202` by the one helper for
  that, `detached` in `src/http/routes.ts`. What only the running operation finds out (nothing
  to back up yet, a server container that does not answer) is its outcome, not a refusal.
- `content.yaml` and `instance.yaml` are read and written by the config store only.
- Every `/api` route declares its access level with `allow(...)` from `src/http/access.ts`; the
  manager refuses to start otherwise. Routes live in the route module of their subject, each a
  `Routes` (`src/http/routes.ts`) that receives the same `Services`; `app.ts` only assembles.
- The UI imports only `src/shared/` of the manager, and `src/shared/` imports nothing outside
  itself (its tests `vitest`): what the UI needs of the server's knowledge goes there, and the
  server's own code, such as the zod schemas, stays out. `src/imports.test.ts` checks both
  directions by reading the import statements.
- The mission folder and `profiles/` on the server are the only truth; the manager keeps no copy.
- No IP addresses are stored or logged.
- The images contain no server content.
- Everything is English: UI, messages, code, comments, docs. New dependencies only with a good
  reason.
- Request bodies are parsed with a zod schema declared next to the routes; where the API has a
  type for the body in `src/shared/`, the schema states it with `satisfies z.ZodType<Type>`.
- Docs live in `docs/`, each fact in one place; keep them true when the behaviour changes.

## UI

- Loading: `useLoad(load, { every, key })` loads, reloads every `every` ms and loads again when
  `key` changes; `Loaded` renders what it returns (the failure with a retry, `Loading …`, the
  empty text, or the data).
- Config forms: `useInstanceForm` and `useContentForm` (`pages/config/form.ts`) hold a draft and
  save what their spec writes as a function of the config saved last; `saveInstance` and
  `saveContent` apply it to the latest config, so two saves in a row never undo each other. A
  list field marks the rows of the problem it shows, from the same result as the message.
  `{ retry: true }` applies a change refused as outdated once more to the reloaded config; only
  for changes that are a function of the saved config alone (adding a mod), never for drafts.
- Dialogs that ask for input are a `FormDialog`; its `error` shows why the last submit failed
  inside the dialog (a toast would be behind it). A file to upload is an `UploadButton`.
- Stylesheets: `styles.css` is imported first (`main.tsx`); a page imports its own after it, so a
  page rule of the same specificity wins over a shared one. What more than one page uses stays in
  `styles.css`, and repeated values become tokens in its `:root`.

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
- **Mod module**: what the manager offers for one particular mod, active only while that mod is in the mod list (`src/shared/modules.ts`, `src/modules/`); its UI carries the mod's title as a tag (`ModTag`).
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
