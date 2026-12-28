<div align="center">

# DayZ Server Manager

**Run your DayZ server from the browser.**<br>
Install, update, mod, restart, back up and moderate: one self-hosted web UI, in Docker.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Docker Compose](https://img.shields.io/badge/runs%20on-Docker%20Compose-2496ED.svg)
![Node 24](https://img.shields.io/badge/node-24-339933.svg)

[Quick start](#quick-start) · [Features](#features) · [Documentation](#documentation)

![The Overview page: server state, the next restart, available updates, performance charts and the activity history](docs/images/overview.png)

</div>

## Why

Running a community DayZ server usually means a shell, a pile of config files and a restart
script that someone wrote years ago. This manager puts all of it behind one page, so you and
your admins can look after the server without touching the machine.

- **Set up in minutes.** A wizard asks for a Steam account, then downloads the server and your
  Workshop mods.
- **Updates without the 3 a.m. alarm.** New game builds and mod updates are found on their own.
  Players get a warning in game, and the server restarts cleanly.
- **Safe to hand over.** Moderators, admins and owners each get their own login and their own
  rights. Every change shows up in the history with a name on it.
- **Nothing gets lost.** Backups on every restart, restores in a few clicks, and config packages
  that move a tested setup from your test server to the live one.

## Features

| | |
| --- | --- |
| 🖥️ **Server** | Start, stop, restart now or with an in-game countdown. Planned restarts, clean shutdowns that let the world save, crash reports. |
| 🧩 **Mods** | Workshop mods in load order, collections, Workshop search, required mods added for you. Mod updates download while the game runs. |
| 📝 **Config** | Edit the mission and `profiles/` files in the browser, economy files per mod, settings pages for popular mods, a config check that finds mistakes before players do. |
| 👥 **Players** | Who is online, chat, kick, ban, whitelist, priority queue, welcome and scheduled messages. |
| 💾 **Backups** | World backups and restores, uploads and downloads, wipes, config packages with a preview of every change. |
| 📈 **Monitoring** | Live log, log files, CPU, memory and player charts, an activity history, Discord and webhook notifications with a kill feed. |

![The Mods page: Workshop mods in load order with their IDs](docs/images/mods.png)

## Quick start

You need Docker with Compose on an x86-64 machine (8 GB of memory or more for a modded server)
and a Steam account that owns DayZ.

```sh
git clone https://github.com/Krischan-Klug/dayz-server-manager.git
cd dayz-server-manager
cp .env.example .env    # optional: UI_PASSWORD, ports, time zone
docker compose up -d --build
docker compose logs manager | grep "Setup code"
```

Open <http://localhost:8080>, enter the setup code and follow the wizard. **Install and start**
downloads the server; then join in game at `127.0.0.1:2302`.

> [!IMPORTANT]
> On a machine reachable from the internet, set `UI_PASSWORD` (at least 10 characters) before
> the first start, and read [Deploying](docs/deploying.md).

More in [Getting started](docs/getting-started.md), including how to update the manager.

## How it works

Two containers share one data volume. The `manager` runs the web UI and does the work: Steam,
RCon, schedules, backups. The small `server` container only runs the game, DayZ's Linux dedicated
server, so updating the manager never stops the game. Your server content stays yours: the manager ships no missions,
mods or configs. One manager runs one server; more on the [architecture](docs/architecture.md).

## Documentation

| | |
| --- | --- |
| [Getting started](docs/getting-started.md) | Requirements, setup wizard, first join, updating |
| [Running the server](docs/server.md) | Restarts, updates, crashes, logs and monitoring |
| [Mods and config](docs/mods-and-config.md) | Mods, game settings, config files, economy, config check |
| [Mod modules](docs/mod-modules.md) | Settings for Expansion, Community Online Tools, BaseBuildingPlus |
| [Players](docs/players.md) | Online players, chat, bans, whitelist, messages |
| [Backups and config packages](docs/backups-and-config-packages.md) | Backups, restores, wipes, moving a setup |
| [Hooks](docs/hooks.md) | Discord and webhooks, live status, kill feed |
| [Users and roles](docs/users-and-roles.md) | Roles, sessions, audit |
| [Deploying](docs/deploying.md) | Public servers, reverse proxy, firewall, Coolify |
| [Architecture](docs/architecture.md) · [Reference](docs/reference.md) · [Development](docs/development.md) | How it is built, the HTTP API, working on the code |

## Contributing

Bugs, ideas and security reports go into an
[issue](https://github.com/Krischan-Klug/dayz-server-manager/issues); see [SECURITY.md](SECURITY.md)
for security problems. Pull requests are welcome, best for an issue and after reading the docs
page of the area you change. [Development](docs/development.md) has the commands and the rules.

## License

[MIT](LICENSE). The UI bundles React and CodeMirror with its Lezer parsers (all MIT); the images
are built on Node.js and Debian. The manager downloads SteamCMD and the DayZ server from Valve's servers; their use
is subject to the Steam Subscriber Agreement and the terms of DayZ.

Not affiliated with or endorsed by Bohemia Interactive or Valve. DayZ is a trademark of Bohemia
Interactive a.s.; Steam is a trademark of Valve Corporation.
