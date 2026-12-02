# Development

How the code is organised, how to run it, and the rules it keeps. How the parts work together at
runtime is in [Architecture](architecture.md), the API in the [reference](reference.md).

## Commands

Node 24 or newer.

```sh
npm install
npm test            # Vitest: backend, runner and shared code
npm run typecheck   # backend, UI and runner
npm run dev         # UI with hot reload against the running manager container
npm run build       # backend to dist/, UI to dist/ui
```

`npm run dev` serves the UI with Vite and forwards `/api` to `http://127.0.0.1:8080`, so start the
instance first with `docker compose up -d --build`. Run the tests from a shell with GNU tar (Git
Bash on Windows); the archive tests need it.

## Layout

| Path | Contents |
| --- | --- |
| `src/main.ts` | Entry point of the manager: TypeScript on Node with Fastify. |
| `src/http/` | Routes, access control, sessions, security headers, `changed` sentences. |
| `src/shared/` | Shared by backend and UI: the API types (`types.ts`), roles (`roles.ts`), hooks (`hooks.ts`), message and `serverDZ.cfg` helpers. |
| `src/config/` | Config schema (`schema.ts`), defaults, the store for `instance.yaml` and `content.yaml`, the config files. |
| `src/maintenance/` | The restart coordinator: schedule, update checks and the plan. |
| `src/server/` | Server controller, runner client, RCon, mod installation, `serverDZ.cfg`. |
| `src/players/`, `src/hooks/`, `src/economy/`, `src/checks/`, `src/steam/` | Players and bans, outgoing hooks, economy files, config check, SteamCMD and Workshop API. |
| `src/events.ts` | The one event source for history, log and hooks. |
| `ui/` | React with Vite; pages in `ui/src/pages/`. |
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
- Docs live in `docs/`, each fact in one place; keep them true when the behaviour changes.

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
