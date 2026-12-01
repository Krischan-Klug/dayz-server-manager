# Getting started

This page takes you from an empty machine to a running DayZ server you can join: what you need,
how to start the instance, the optional settings in `.env`, the setup wizard, and how to connect
with the game.

## Requirements

- A machine with Docker and Docker Compose. The game runs on Linux inside the containers, so any
  Docker host works, Docker Desktop on Windows or macOS included.
- Disk space for the server installation (several gigabytes), the mods and the world backups.
- A Steam account that owns DayZ, with Steam Guard turned off. A separate account for the server
  works well. Without such an account the server cannot be downloaded or updated, and mods cannot
  be downloaded. Enter the account name, not the e-mail address.
- Optional: a Steam Web API key from <https://steamcommunity.com/dev/apikey> (any domain name
  works, for example `localhost`). It enables the Workshop search and adds the mods a mod requires.
  The Steam account it belongs to must not be limited (at least 5 USD spent in the store).

## Start the instance

From the project folder:

```sh
docker compose up -d --build
```

This builds and starts the two containers of one instance, `manager` and `server`, see
[Architecture](architecture.md). The UI is then at <http://localhost:8080>.

To update the manager later, pull the new version and run the same command. Only the `manager`
container is recreated; the game keeps running.

## Settings in `.env`

Everything Docker needs before the containers exist comes from the environment. All settings are
optional: without a `.env` file every one takes its default. To change one, copy `.env.example`
to `.env` and edit it. Accounts and passwords are not set here; they are entered in the setup
wizard and kept in the manager's own volume.

| Variable | Default | Meaning |
| --- | --- | --- |
| `UI_PASSWORD` | unset | Password of the built-in owner `owner`, see [Users and roles](users-and-roles.md). Set it on a server that is reachable from the internet: without it, the first visitor of the UI becomes the owner. The UI cannot change it; changing it here signs every user out. |
| `INSTANCE` | `dayz` | Name of the instance. Docker uses it for the containers and the volumes. |
| `SERVER_PORTS` | `2302-2305` | Published UDP range of the game. Players connect to the first port. |
| `QUERY_PORT` | `27016` | Steam query port. 27016 is the game's default, which launchers and LAN discovery expect. It must lie outside `SERVER_PORTS` and must not be the port right after the range. |
| `UI_PORT` | `8080` | Local port of the UI, published on `127.0.0.1` only (`compose.override.yaml`). |
| `TZ` | `Europe/Berlin` | Time zone of both containers, and so of the restart times. |
| `RCON_PASSWORD` | random | RCon is used only between the two containers and never published. Left empty, a random password is created once and kept in the data volume. At most 32 ASCII characters without spaces: BattlEye ignores longer passwords, and the manager refuses to start with one. |
| `TRUST_PROXY` | unset | Reverse proxies whose `X-Forwarded-For` is believed, see [Deploying](deploying.md#reverse-proxy). |
| `COOKIE_SECURE` | unset | `true` always marks the session cookie `Secure`, see [Deploying](deploying.md#reverse-proxy). |

RCon listens on the port right after `SERVER_PORTS` (2306 with the defaults), inside the compose
network only.

### A second instance on the same machine

Give it its own env file with another `INSTANCE`, its own `SERVER_PORTS` range (for example
`2402-2405`), its own `QUERY_PORT` (for example `27017`) and its own `UI_PORT`, then start it with
that file:

```sh
docker compose --env-file .env.second up -d --build
```

## Setup wizard

Open the UI. On a fresh instance it shows the setup wizard:

1. **Owner**: the name and password you sign in with. This step is skipped when `UI_PASSWORD`
   is set; you then sign in as `owner` with that password before the wizard starts.
2. **Steam account**: account name and password. The manager signs in to Steam once to check
   them. When the server is already installed, you can choose **Continue without a Steam
   account**; game updates and mods then do not work until an account is added.
3. **Steam Web API key**: optional, checked with one Workshop search.
4. **Server**: server name, max players, join password (empty means anyone can join) and an
   optional admin password for `#login` in the game chat.
5. **Ready**: a summary. Finishing it saves everything, signs you in and starts the server.

> **Without `UI_PASSWORD`, whoever opens the UI first becomes the owner.** On a machine that is
> reachable from the internet, set `UI_PASSWORD` before the first start.

The first start downloads SteamCMD, the server and the mods; the Overview shows the progress.
Everything the wizard asks for can be changed later: the Steam account, the API key and the admin
password under Config → Accounts, the server settings under Config → Game settings, see
[Configuration](configuration.md). More users are added under Config → Users.

## Join the server

Once the Overview shows the server as **Running**, connect in the game or a launcher:

- On the same machine: `127.0.0.1:2302` (the first port of `SERVER_PORTS`).
- From elsewhere: the machine's address and the same port. The UDP range of `SERVER_PORTS` and
  the UDP `QUERY_PORT` must be reachable, see [Deploying](deploying.md).

Launchers and the in-game server browser find the server through the query port. With the
default `27016` it is also found on the local network.

## Next steps

- Add mods: [Mods](mods.md).
- Set restart times, warnings and messages: [Configuration](configuration.md).
- Run it on a public server: [Deploying](deploying.md).
