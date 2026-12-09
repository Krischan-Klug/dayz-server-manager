# DayZ Server Manager

A self-hosted web UI to install, run, update and moderate a DayZ server in Docker.

![The Overview page: server status with start and stop controls, the next planned restart, available updates, performance charts and the Activity history](docs/images/overview.png)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Docker Compose](https://img.shields.io/badge/runs%20on-Docker%20Compose-2496ED.svg)
![Node 24](https://img.shields.io/badge/node-24-339933.svg)

## What it is

For people who run a community DayZ server and want to manage it from the browser instead of a
shell: install the server and Workshop mods, schedule restarts, edit the config files, handle
players and take backups. Moderators and admins get their own accounts with fitting rights.

What it deliberately is not:

- **One server per manager.** Each instance is its own pair of containers; run a second instance
  for a second server.
- **The Linux server build, in Docker.** The game runs as DayZ's Linux dedicated server (PC) inside
  a container; a Linux machine or Docker Desktop on Windows works as a host (x86-64 only).
- **No server content.** It ships no missions, mod lists or configs; you bring your own or start
  from the stock mission.

## Features

**Server**
- Installs and updates the server and mods through SteamCMD; mod updates download while the game
  runs.
- Planned restarts (fixed times, game and mod updates, manual) merged into one plan with in-game
  warnings.
- Clean stops that let the world save, crash recovery and copyable crash reports.

**Mods and config**
- Workshop mods in load order, collections, Workshop search and required mods.
- Editor for the mission and `profiles/` files, per-mod economy files, missing vanilla items.
- A read-only config check for broken XML/JSON, economy registrations, duplicate types and mod
  order.

**Players**
- Online list, chat from the admin log, known players, kick, ban (BattlEye), whitelist and priority
  queue.
- Welcome, recurring and direct in-game messages.

**Data**
- World backups and restores by part, with uploads and downloads; wipes.
- Config packages to move a tested setup from a test to a live instance, with a diff preview.

**Monitoring**
- Status, live log, log file viewer, CPU, memory, player and disk charts.
- Event history and hooks to Discord or any webhook, with a kill feed and a live status message.

**Access**
- Users with the roles moderator, admin and owner; every change is attributed in the history.

## Quick start

You need Docker with Compose on an x86-64 machine with enough memory for a DayZ server (8 GB or
more for a modded one), and a Steam account that owns DayZ (with Steam Guard on, the setup asks for a code once).

```sh
git clone https://github.com/Krischan-Klug/dayz-server-manager.git
cd dayz-server-manager
cp .env.example .env    # optional: UI_PASSWORD, ports, time zone
docker compose up -d --build
docker compose logs manager | grep "Setup code"
```

This runs `main`, the newest code. To run a release instead, check out its tag
(`git checkout vX.Y.Z`, see the Releases page) before `docker compose up`.

Open <http://localhost:8080>. The setup wizard asks for the setup code from the manager log (not
needed with `UI_PASSWORD`), an owner account, the Steam account and an optional Steam Web API key.
**Install and start** then downloads and starts the server; connect in game to `127.0.0.1:2302`.

> **Set `UI_PASSWORD` on any machine reachable from the internet** (at least 10 characters).
> Without it, the setup is protected only by the setup code in the manager log.

To update, check out the new release (or pull `main`) and run `docker compose up -d --build` again;
the game keeps running. Read the upgrade notes in the [changelog](CHANGELOG.md) first. Details:
[Getting started](docs/getting-started.md#updating).

## How it works

```text
 browser ──HTTP──► manager ──runner API, RCon──► server ◄──UDP── players
                   UI, API, SteamCMD,            runner, owns the
                   schedule, backups, hooks      DayZServer process
                      │                             │
                      └──── data volume (/data) ────┘
                            server, mods, mission, backups, history
```

The `manager` container holds the UI and does the work; the small `server` container only owns the
game process, so updating the manager never stops the game. Both share one data volume; the
manager's secrets and SteamCMD sit in two more volumes that only the manager mounts, so the game
can neither read the secrets nor replace a program the manager runs. See
[Architecture](docs/architecture.md).

## Documentation

| Page | For |
| --- | --- |
| [Getting started](docs/getting-started.md) | Start here: requirements, `.env`, setup wizard, joining. |
| [Running the server](docs/server.md) | Starts, stops, planned restarts, updates, crashes, logs and monitoring. |
| [Mods and config](docs/mods-and-config.md) | Mods, game settings, config files, economy files, config check. |
| [Mod modules](docs/mod-modules.md) | Features for particular mods: Expansion chat, COT admins, BaseBuildingPlus settings. |
| [Players](docs/players.md) | Online and known players, chat, bans, whitelist, priority queue, in-game messages. |
| [Backups and config packages](docs/backups-and-config-packages.md) | Backups, restores, wipes, moving a setup between instances. |
| [Hooks](docs/hooks.md) | Discord and webhooks, live status message, kill feed. |
| [Users and roles](docs/users-and-roles.md) | Roles, the first owner, sessions, audit. |
| [Deploying](docs/deploying.md) | Public servers: reverse proxy, firewall, Coolify, security. |
| [Architecture](docs/architecture.md) | Containers, volumes and files, events, SteamCMD. |
| [Reference](docs/reference.md) | HTTP API, events and webhook payload, archive layouts. |
| [Development](docs/development.md) | Commands, code layout, rules. |

## Development

```sh
npm install
npm test
npm run typecheck
npm run dev    # UI with hot reload against the running manager container
```

TypeScript on Node 24 with Fastify, UI in React with Vite. See [Development](docs/development.md).

## Contributing

Bugs, security problems and ideas all go into an
[issue](https://github.com/Krischan-Klug/dayz-server-manager/issues). Pull requests are welcome
too, best for an issue and after reading the docs page for the area you change.

Issues and pull requests are gone through in batches. A change may land as a patch that combines
or reworks several of them instead of a direct merge; its authors are credited. For security
problems, [SECURITY.md](SECURITY.md) says what to include and what is in scope.

## License

[MIT](LICENSE). The UI bundles React and CodeMirror with its Lezer parsers (all MIT); the images
are built on Node.js and Debian. The manager downloads SteamCMD and the DayZ server from Valve's
servers at run time; their use is subject to the Steam Subscriber Agreement and the terms of DayZ.

This project is not affiliated with or endorsed by Bohemia Interactive or Valve. DayZ is a
trademark of Bohemia Interactive a.s.; Steam is a trademark of Valve Corporation.
