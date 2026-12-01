# Development

How the code is organised, how to run the tests and the UI with hot reload, and the conventions
the project keeps. For how the parts work together at runtime, see
[Architecture](architecture.md).

## Commands

```sh
npm install
npm test            # Vitest: backend, runner and shared code
npm run typecheck   # backend, UI and runner
npm run dev         # UI with hot reload against the running manager container
npm run build       # backend to dist/, UI to dist/ui
```

`npm run dev` serves the UI with Vite and forwards `/api` to `http://127.0.0.1:8080`, so start
the instance first with `docker compose up -d --build`. Node 24 or newer is required.

## Layout

| Path | Contents |
| --- | --- |
| `src/` | Backend: TypeScript on Node 24 with Fastify. Entry point `src/main.ts`. |
| `src/http/` | Routes, access control, sessions and security headers. |
| `src/shared/` | Code and types shared by the backend and the UI: the API contract (`types.ts`), roles (`roles.ts`), hooks (`hooks.ts`), message and `serverDZ.cfg` helpers. |
| `src/config/` | Config schema (`schema.ts`), defaults, the store for `instance.yaml` and `content.yaml`, and the config files. |
| `src/maintenance/` | The restart coordinator: schedule, update checks and the plan. |
| `src/server/` | Server controller, runner client, RCon, mod installation, `serverDZ.cfg`. |
| `src/players/`, `src/hooks/`, `src/economy/`, `src/checks/`, `src/steam/` | Players and bans, outgoing hooks, economy files, the config check, SteamCMD and the Workshop API. |
| `src/events.ts` | The one event source for history, log and hooks. |
| `ui/` | UI: React with Vite. Pages in `ui/src/pages/`. |
| `runner/` | The runner: one dependency-free JavaScript file with JSDoc types, `runner/runner.mjs`, with its own Dockerfile. `npm test` and `npm run typecheck` cover it. |
| `Dockerfile`, `compose.yaml` | The manager image and the instance. |

## Contracts

- The API contract is `src/shared/types.ts` and, for hooks, `src/shared/hooks.ts`.
- The config schema is `src/config/schema.ts`; `content.yaml` ignores unknown keys so config
  packages of other versions stay importable, `instance.yaml` drops them.
- Every `/api` route declares who may use it with `allow(...)` from `src/http/access.ts`; the
  manager refuses to start with a route that does not. See
  [Users and roles](users-and-roles.md#reference-roles-in-code).

## Environment of the manager process

Besides the variables in [Getting started](getting-started.md#settings-in-env), the manager reads
these, which `compose.yaml` leaves at their defaults. They are useful when running it outside the
containers, for tests for instance.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` | Port of the UI and API. |
| `DATA_DIR` | `/data` | The data volume. |
| `SECRETS_DIR` | `/secrets` | The secrets volume. |
| `RUNNER_URL` | `http://server:8090` | The runner in the `server` container. |

## Linux specifics

The manager takes care of what the Linux server needs: mod files must be lowercase, and the
BattlEye config is `beserver_x64.cfg` in lowercase. Archives are written and unpacked with GNU
tar, which the manager image contains; the manager checks every entry itself before unpacking.

## Conventions

- Everything in the manager is English: UI texts, messages, code, comments and documentation.
- The images contain no server content: missions, mod lists and config files are data of the
  instance.
- New dependencies only with a good reason.
- Documentation lives in `docs/`, one page per task, linked from the table in the
  [README](../README.md).
