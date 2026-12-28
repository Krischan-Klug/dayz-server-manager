# Architecture

How one instance is built: two containers, three volumes, the files of an instance and the event
source. The images contain no server content: mission, mods and config files are data of the
instance and live in its volume.

## Two containers

| Service | Role |
| --- | --- |
| `manager` | Web UI and API, configuration, SteamCMD, schedule, backups, RCon. The only service that mounts the secrets and Steam volumes. |
| `server` | The runner (`runner/runner.mjs`): a small script whose only job is to own the `DayZServer` process. It publishes the game ports. |

The manager starts and stops the game through the runner's HTTP API on port 8090. It is reachable
only inside the compose network and authenticated with a token both sides keep in the data volume;
only `GET /health`, which the image's health check asks, needs none and tells nothing else.
The runner streams the game's output to the manager and reports the game's CPU load (sampled every
5 seconds from `/proc`), its resident memory and the memory it may use (the container's limit,
or the machine's memory when that is smaller). RCon
goes from the manager to the `server` container directly and is never published; it listens on the
port right after `SERVER_PORTS`.

- **Manager updates leave the game running.** A restarted manager takes the running game over:
  same start time, RCon reconnects, crash recovery continues. Stopping the manager never stops the
  game.
- **The runner image rarely changes**: Node and the game's runtime libraries. Only changes under
  `runner/` restart the game.
- **Stopping the `server` container** (also `docker compose down`, which stops it before the
  manager) tells the manager, which stops the game as described in
  [Running the server](server.md#stopping). If the game still runs after a minute, the runner sends
  SIGTERM itself, and SIGKILL 10.5 minutes after the shutdown began, half a minute after the
  manager's own kill, so it acts alone only when the manager is gone. `stop_grace_period` is 11
  minutes. Once the runner is back, the manager decides as on boot whether to start the game.
- **When the runner does not answer**, the state is **Unreachable** and start and stop fail. When
  the answer to a start gets lost although the game started, or the runner already runs a game,
  the manager asks the runner and takes that game over.
- **Container logs** are rotated by Docker: five files of 10 MB per container. The game's output
  is in the `server` container's log; the manager's log has the manager and SteamCMD.

## Volumes and files

Everything an instance owns lives in its data volume, mounted at `/data` in both containers. Two
more volumes are mounted only by the `manager` service, so that the game process, which runs mods
and their scripts, can neither read nor change them:

- `/secrets`: the manager's accounts, users, hooks and session key. Nothing in it is ever exported
  or sent to the browser.
- `/steam`: SteamCMD and its home folder, which holds the saved Steam login. The manager runs
  SteamCMD, so it must not be a program the game could replace.

| Path | Contents |
| --- | --- |
| `/secrets/secrets.json` | The accounts: Steam account, Steam Web API key, in-game admin password. Its existence means the setup is done. |
| `/secrets/users.json` | Users: name, role, scrypt hash with its parameters, created, last sign-in, session id. For the built-in owner only the last two. |
| `/secrets/session-key` | Signs the session cookies. |
| `/secrets/hooks.json` | The [hooks](hooks.md), here because their URLs carry tokens. |
| `/steam/steamcmd/`, `/steam/home/` | SteamCMD, installed on first use, and its home folder with the saved Steam login. |
| `instance.yaml` | The instance settings, see [below](#instanceyaml). |
| `content/content.yaml` | Mission, mods, server mods, `serverDZ.cfg` entries. |
| `events.jsonl` | Event history, the newest 2000 events. |
| `metrics.jsonl` | One sample a minute of players, CPU and memory, seven days. |
| `players.json` | [Known players](players.md#known-players). |
| `crashes/` | [Crash reports](server.md#crash-reports), the newest 10. |
| `packages/` | The package list: config packages created, exported and saved before an import. |
| `backups/` | World backups. |
| `server/` | The DayZ server with Workshop downloads, `mpmissions/` and `profiles/`. |
| `home/` | The game's home folder. |
| `runner-token`, `rcon-password` | Shared by the two containers by design, created on first start. `RCON_PASSWORD` replaces the second. |

Keys that this version does not know are ignored when `instance.yaml`, `content.yaml`,
`secrets.json`, `users.json`, `hooks.json` or `players.json` is read, at every level, and missing
keys take their defaults. So files and config packages of older or newer versions still load. The
next save writes only the keys this version knows. Tolerance ends there: what remains of
`instance.yaml` or `content.yaml` must be what a save would accept, values and the rules across
keys alike, or the file is [invalid](mods-and-config.md#game-settings). The four JSON files carry
`"version": 1`, the place for a migration should their meaning ever change. A file in `/secrets`
that cannot be read at all stops the manager with a message that names it, instead of starting with
empty accounts, users or hooks; repair it or put back a copy. An unreadable `players.json`, only a
list of who was seen, is renamed to `players.json.unreadable` and a new list begins.

Every file is written to a temporary name, flushed to disk and then renamed, so after a power loss
it holds the old or the new content.

Archives are written under a temporary name and renamed when complete. An unfinished write is
never listed and is removed with the next start.

### What the game can change

The game process, and with it every mod's scripts, can write to the whole data volume. So the
manager never follows a symbolic link below `profiles/` or the mission, deletes only files inside
the server folder, and runs nothing from the data volume. What the game can still change is what it
needs or what serves it: `instance.yaml` and `content/content.yaml` (and with them its own launch
arguments, mods and `serverDZ.cfg` entries), the history in `events.jsonl`, the backups, config
packages and crash reports. It cannot reach the accounts, users, hooks, session key or SteamCMD.
The history is therefore a record of what happened, not proof against a compromised game server.

### Instance and content

What the server is and how this installation runs it are split on purpose:

- **Instance** (`instance.yaml` with the instance settings, `/secrets`): what differs between a test and a production server,
  such as name, passwords and restart times. It never leaves the instance.
- **Content** (`content/`): what the server is: mission, mods and `serverDZ.cfg` entries. Config
  packages carry it, together with the mission folder and `profiles/`, to another
  instance, see [Backups and config packages](backups-and-config-packages.md#config-packages).

Both files have one reader and writer in the manager, the config store (`src/config/store.ts`):
it holds a file to what a save accepts, goes on with the last valid version while a file is
invalid, and tells versions apart for the saves of the Config pages. A config package gets the
content from it and hands the imported content to it.

### `instance.yaml`

Defaults are in `src/shared/defaults.ts`.

| Key | Default | UI |
| --- | --- | --- |
| `name` | `DayZ Server` | Game settings → Server name |
| `maxPlayers` | `60` (1 to 127) | Game settings → Max players |
| `password` | empty | Game settings → Join password |
| `autoStart` | `true` | Game settings → Start automatically |
| `launchArgs` | `-adminlog`, `-dologs`, `-freezecheck`, `-limitFPS=200` | Backups & logs → Admin log and Server log (`-adminlog`, `-dologs`), Restarts → Frozen server (`-freezecheck`), Game settings → Server FPS limit (`-limitFPS=<n>`); other arguments are kept as written |
| `keepLogs` | `20` | Backups & logs → Logs to keep |
| `restart.times` | `04:00`, `10:00`, `16:00`, `22:00` | Restarts → Times |
| `restart.warnMinutes` | `15`, `5`, `1` | Restarts → Warnings |
| `restart.message` | `Server restart in {minutes} min: {reason}.` | Restarts → Message |
| `updates.checkMinutes` | `10` (at least 2) | Updates → Check every |
| `updates.game`, `updates.mods` | `true` | Updates → Game updates, Mod updates |
| `updates.restartDelayMinutes` | `5` | Updates → Restart delay |
| `messages.welcome`, `messages.recurring` | empty | Messages |
| `backup.onRestart` | `true` | Backups & logs → Back up on every planned restart |
| `backup.keep` | `14` | Backups & logs → Automatic backups to keep |

## Events

Everything that happens to the server goes through one event source (`src/events.ts`): the
Activity card, the manager log and the [hooks](hooks.md) all receive the same events. The history
keeps the newest 2000 in `events.jsonl`; like `metrics.jsonl` the file is appended to and rewritten
atomically with only the kept entries once it has grown to twice that. When it cannot be written, for instance on a full disk,
it lives on in memory, the hooks still get every event, and the failure is logged once. The event
types are listed in the [reference](reference.md#events). Planned restarts likewise have one
owner, the coordinator in `src/maintenance/`, see [Running the server](server.md#planned-restarts).

## Game logs

The manager shows the game's logs (Console → Log files) and writes a crash report when the game
exits unexpectedly; it does not analyse them, that is left to the user's own tools. Two exceptions
read the admin log of a run (`profiles/*.ADM`): player deaths for the
[kill feed](hooks.md#kill-feed) (`src/players/adminlog.ts`) and the [chat](players.md#chat)
(`src/players/chat.ts`). Neither keeps player IDs or positions.

## Operations

Only one operation runs at a time: a start, a stop, or work that needs the game stopped. For
that work the controller has one primitive, `whileStopped` (`src/server/downtime.ts`): stop the
game cleanly, run a task, start the game again. Backups, restores, wipes and config package
imports are tasks for it, and so is a restart, whose task is the backup of a planned restart or
nothing. The controller knows nothing about backups: the coordinator hands a planned restart its
backup task, which `Backups` makes. The controller records the lifecycle events (`started`,
`stopped`, `restarted` with the reason the coordinator gives, `crashed`).

An operation by hand has one shape on its way in: the route checks the request and refuses what
cannot work while nothing has changed; then the coordinator lets it begin (`manual`), refusing
with `409` while another operation runs, and only then drops the plan and ends a mod download
ahead; the answer is `202`, and the operation runs on by itself.

## SteamCMD

SteamCMD gets its commands as a script file in the manager's temporary folder, readable only by
the manager and deleted after the run, never as arguments: SteamCMD splits arguments at every `+`,
so a password like `x +quit` would turn into commands.

- Account names must match Steam's rules (3 to 64 letters, digits or `_`). Passwords with `"` or
  control characters cannot be passed and are refused.
- SteamCMD is never asked for input. With Steam Guard on, a check without a code fails with
  `SteamGuardRequired` (HTTP 422, `guardRequired: true`). The UI then asks for the code and repeats
  the check with it on the login line (`login <name> <password> <code>`). SteamCMD keeps what that
  login authorizes in its home folder, the steam volume, so every later login uses the password
  alone; the code is used for the check and never saved. If Steam Guard stops a later login, for
  instance when the steam volume was lost, the message points to Config → Access & permissions,
  where entering the account again asks for a new code. When Steam waits for a confirmation in the
  Steam app instead, the check gives up after 3 minutes and says so.
- A run that prints nothing for too long is stopped with a message: 3 minutes for a login check,
  5 for the update check, 60 for downloads, since a Workshop item prints nothing until complete.
- Stopping a run, after such a silence or when a manual operation takes over from a mod download,
  ends its whole process group: `steamcmd.sh` and the SteamCMD binary it runs. The next run starts
  only once nothing of the one before is left.
- SteamCMD installs itself on first use. A failed or incomplete download leaves nothing behind and
  is retried cleanly the next time.

Archives are written and unpacked with GNU tar, which the manager image contains; the manager
checks every entry itself before unpacking.
