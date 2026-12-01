# DayZ Server Manager

Runs a DayZ server on Linux in Docker and manages it through a web UI. It is meant for server
admins who want to install, update, configure and moderate their server from the browser, without
a shell. One instance is two containers that share one data volume; the images contain no server
content.

## Features

- Install and update the server and Workshop mods through SteamCMD.
- Start, stop and restart, with crash recovery and crash reports.
- Planned restarts for fixed times, game updates and mod updates, with in-game warnings.
- Mods with load order, Workshop search and required mods.
- Config editor for mission and `profiles/` files, per-mod economy files and a config check.
- Players: kick, ban, whitelist, priority queue, welcome and scheduled messages.
- World backups, restores and wipes.
- Config packages to carry a tested setup from one instance to another, with a diff preview.
- Event history, live log, log file viewer and performance charts.
- Hooks to Discord and other web services, with a kill feed and a live status message.
- Users with the roles moderator, admin and owner.

## Quick start

Requirements: Docker with Compose, and a Steam account that owns DayZ with Steam Guard off.

```sh
cp .env.example .env    # optional: ports, time zone, UI_PASSWORD
docker compose up -d --build
```

Open <http://localhost:8080> and follow the setup wizard: owner, Steam account, optional Steam
Web API key, server name and passwords. The server then installs and starts; connect in game to
`127.0.0.1:2302`.

> **Without `UI_PASSWORD`, whoever opens the UI first becomes the owner.** On a machine that is
> reachable from the internet, set `UI_PASSWORD` in `.env` before the first start.

To update the manager, run `docker compose up -d --build` again; the game keeps running.

## Documentation

| Page | What it covers |
| --- | --- |
| [Getting started](docs/getting-started.md) | Requirements, install, `.env` settings, setup wizard, joining the server. |
| [Configuration](docs/configuration.md) | Config sections: game settings, restarts, messages, updates, backups and logs, accounts. |
| [Mods](docs/mods.md) | Adding, ordering and updating Workshop mods, required mods. |
| [Config files and economy](docs/config-files-and-economy.md) | The file editor, per-mod economy files, vanilla items and the config check. |
| [Players](docs/players.md) | Online players, known players, bans, whitelist and priority queue. |
| [Backups and config packages](docs/backups-and-config-packages.md) | World backups, restores, wipes, and moving configuration between instances. |
| [Logs and monitoring](docs/logs-and-monitoring.md) | Overview, live log, log files, performance, history, crash recovery and crash reports. |
| [Hooks](docs/hooks.md) | Discord and webhook notifications, kill feed, live status message, payload reference. |
| [Users and roles](docs/users-and-roles.md) | Roles, the built-in owner, managing users, sessions and audit. |
| [Deploying](docs/deploying.md) | Running on a public server: reverse proxy, firewall, Coolify, security notes. |
| [Architecture](docs/architecture.md) | The two containers, volumes and files, what a start does, events, SteamCMD. |
| [Development](docs/development.md) | Code layout, tests, contracts and conventions. |

## Development

```sh
npm install
npm test
npm run typecheck
npm run dev    # UI with hot reload against the running manager container
```

Backend: TypeScript on Node 24 with Fastify. UI: React with Vite. See
[Development](docs/development.md).

## License

[MIT](LICENSE)
