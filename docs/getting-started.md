# Getting started

From an empty machine to a server you can join. For a machine that is reachable from the
internet, read [Deploying](deploying.md) before the first start.

## Requirements

- Docker with Docker Compose on an x86-64 machine (no ARM: the DayZ server and SteamCMD are x86
  programs). The game runs on Linux inside the containers, so Docker Desktop on Windows works too.
  This manages DayZ's PC server only, not console servers.
- Memory for the game: a DayZ server takes several gigabytes, more with large maps, many mods and
  many players; plan 8 GB or more for a modded server, plus about half a gigabyte for the manager.
- Disk space for the server (about 3 GB), the mods (often many gigabytes) and the world backups.
- A Steam account that owns DayZ. Without it the server and the mods cannot be downloaded or
  updated. With Steam Guard on, the setup asks once for a code, from the e-mail Steam sends or from
  your authenticator app; confirming the login in the Steam app does not work. A separate account
  for the server keeps your own account's Steam Guard settings out of it, but it has to own its own
  copy of DayZ. Use the account name, not the e-mail address.
- Optional: a Steam Web API key from <https://steamcommunity.com/dev/apikey> (any domain name
  works, for example `localhost`). It enables the Workshop search and adds the mods a mod
  requires. The Steam account it belongs to must not be limited (at least 5 USD spent in the
  store).

## Start

From the project folder:

```sh
docker compose up -d --build
```

The UI is then at <http://localhost:8080>. Without `UI_PASSWORD`, the setup wizard first asks for
the setup code, which the manager prints to its log:

```sh
docker compose logs manager | grep "Setup code"
```

## Updating

Read the "Upgrading" notes of the new version in `CHANGELOG.md` first. Then, in the project folder:

```sh
git fetch --tags
git checkout vX.Y.Z            # the release to run, see the Releases page; on main: git pull
docker compose up -d --build
```

Only the `manager` container is recreated and the game keeps running, unless the release changed
the runner (`runner/`), which the changelog says. The data, secrets and Steam volumes are kept.

## Settings in `.env`

All settings are optional; without a `.env` file each takes its default. To change one, copy
`.env.example` to `.env`. Accounts and passwords are not set here but in the setup wizard.

| Variable | Default | Meaning |
| --- | --- | --- |
| `UI_PASSWORD` | unset | Password of the built-in owner `owner`, at least 10 characters, see [Users and roles](users-and-roles.md#the-first-owner). The UI cannot change it; changing it signs every user out. |
| `INSTANCE` | `dayz` | Name of the instance; Docker uses it for the containers and volumes. |
| `SERVER_PORTS` | `2302-2305` | Published UDP range of the game. Players connect to the first port. RCon listens on the port after the range, inside the compose network only. |
| `QUERY_PORT` | `27016` | Steam query port, the game's default, which launchers and LAN discovery expect. Outside `SERVER_PORTS` and not the port right after it. |
| `UI_PORT` | `8080` | Port the UI is published on (`compose.override.yaml`). |
| `UI_BIND` | `127.0.0.1` | Host address the UI is published on. The default reaches it from the machine itself only. Another address opens it to other machines, see [In your own network](deploying.md#in-your-own-network) first. |
| `TZ` | `UTC` | Time zone of both containers, for example `Europe/Berlin`. A container cannot see the machine's zone, so set it here: it decides the fixed restart times, the times in logs and, when the mission uses the system time (`serverTime = "SystemTime"`), the time of day in the game. |
| `RCON_PASSWORD` | random | Empty: a random one is created once and kept in the data volume. At most 32 ASCII characters without spaces: BattlEye silently ignores longer ones, so the manager refuses to start with one. |
| `TRUST_PROXY` | unset | See [Deploying](deploying.md#reverse-proxy). |
| `COOKIE_SECURE` | unset | See [Deploying](deploying.md#reverse-proxy). |
| `ALLOW_PRIVATE_HOOKS` | unset | `true` allows hooks to this machine and private networks, see [Hooks](hooks.md). |

A second instance on the same machine needs its own env file with another `INSTANCE`,
`SERVER_PORTS` range (for example `2402-2405`), `QUERY_PORT` (for example `27017`) and `UI_PORT`:

```sh
docker compose --env-file .env.second up -d --build
```

## Setup wizard

On a fresh instance the UI opens the setup wizard. It connects the manager to Steam and nothing
more:

- **Welcome**: what is needed. Without `UI_PASSWORD` it asks for the setup code from the manager
  log.
- **Owner**: the first owner's name and password. Skipped when `UI_PASSWORD` is set; you then
  sign in as `owner` first.
- **Steam account**: checked by signing in to Steam once. The first check downloads SteamCMD and
  lets it update itself, which takes a minute or two; the page shows each step with a bar. When
  the server is already installed, you can continue without an account; game updates and mods
  then do not work until one is added.
- **Workshop search**: an optional Steam Web API key, checked with one Workshop search.

The last step saves everything and signs you in. Nothing is downloaded yet: the manager never
installs the server on its own. The closing page offers the two ways to go on, and neither starts
a download:

- **Take over an existing setup** opens Config → Export / Import. Import the
  [config package](backups-and-config-packages.md#config-packages) of a tested instance first, so
  the one download already brings its mission and mods.
- **Start fresh** opens the Overview. **Install and start** in the page header downloads the
  server and the mods (several gigabytes) and starts it.

While that runs, the page header and the Overview show the current step: the game's download with
percentage and size, then each mod by its place and name ("Mod 4 of 14: …"). Steam reports no
percentage for a single mod.

Server name, player limit and join password are set under Config → Game settings, best before the
first start; a new server has no join password, so anyone can join it. The in-game admin password
(typing `#login` and that password in the game chat gives admin rights) is set under Config →
Access & permissions.

Owners change the Steam account, the API key and the admin password later under Config →
Access & permissions, checked the same way. Saved passwords and the key are never shown again. The
admin password is written into `serverDZ.cfg` at the next start; removing it turns `#login` off.

## Join the server

Once the server is **Running**, connect in the game or a launcher to `127.0.0.1:2302` on the same
machine (the first port of `SERVER_PORTS`), or to the machine's address from elsewhere. Launchers
and the in-game server browser find the server through the query port; with the default `27016`
it is also found on the local network.
