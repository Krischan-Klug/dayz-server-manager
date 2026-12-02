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
type check and the tests on Ubuntu for every push and pull request, including the tests that are
skipped on Windows.

Tests sit next to the code they test; `src/http/app.test.ts` drives the whole API. Shared helpers
are in `src/testing.ts` (not part of the build): temp folders that are removed after the test file,
file helpers and a fake server for operations. Tests wait for what they expect, never for a fixed
time: they inject clocks and timings, use Vitest's fake timers, or count what the code under test
did. Output a test does not check is silenced.

## Layout

| Path | Contents |
| --- | --- |
| `src/main.ts` | Entry point of the manager: TypeScript on Node with Fastify. |
| `src/http/` | Routes, access control, sessions, security headers, `changed` sentences. |
| `src/shared/` | Shared by backend and UI: the API types (`types.ts`), events (`events.ts`), hooks (`hooks.ts`), roles (`roles.ts`), text formatting (`format.ts`), message and `serverDZ.cfg` helpers. |
| `src/config/` | Config schema (`schema.ts`), defaults, the store for `instance.yaml` and `content.yaml`, the config files. |
| `src/maintenance/` | The restart coordinator: schedule, update checks and the plan. |
| `src/server/` | Server controller, runner client, RCon, mod installation, `serverDZ.cfg`. |
| `src/players/`, `src/hooks/`, `src/economy/`, `src/checks/`, `src/steam/` | Players and bans, outgoing hooks, economy files, config check, SteamCMD and Workshop API. |
| `src/events.ts` | The one event source for history, log and hooks. |
| `ui/` | React with Vite; pages in `ui/src/pages/`. `async.tsx` loads data and runs actions with toasts, `status.tsx` holds the polled server status, `session.tsx` the signed-in user and the shared config. |
| `runner/` | `runner.mjs`, one dependency-free JavaScript file with JSDoc types, and its own Dockerfile. Covered by `npm test` and `npm run typecheck`. |
| `Dockerfile`, `compose.yaml` | The manager image and the instance. |

## Rules

- Every planned restart goes through `src/maintenance/`; every event through `src/events.ts`;
  every text into the game through the announcer (`src/players/announcer.ts`).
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

## Glossary

- **Instance**: one installation with its two volumes; `instance.yaml` holds what differs between instances.
- **Content**: what the server is (mission, mods, `serverDZ.cfg` entries); a **config package** carries it to another instance.
- **Runner**: `runner/runner.mjs`, which owns the game process, and its client `src/server/runner.ts`.
- **`server` container**: the compose service the runner runs in; **`manager` container**: the UI and API.
- **Event**: something that happened; the **history** keeps them, the **Activity** card shows it. The step a running operation is at is its `operation`.

## Environment of the manager process

Besides the variables in [Getting started](getting-started.md#settings-in-env), the manager reads
these, which `compose.yaml` leaves at their defaults. They help when running it outside the
containers.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` | Port of the UI and API. |
| `DATA_DIR` | `/data` | The data volume. |
| `SECRETS_DIR` | `/secrets` | The secrets volume. |
| `RUNNER_URL` | `http://server:8090` | The runner in the `server` container. |
