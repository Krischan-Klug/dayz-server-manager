# Architecture

How one instance is built: two containers that share a data volume, a second volume for the
manager's secrets, what lives where on disk, what happens on every server start, and the single
event source that feeds the history and the hooks. The images contain no server content: the
mission, the mods and the config files are data of the instance and live in its volume.

## Two containers

| Service | What it does |
| --- | --- |
| `manager` | Web UI and API, configuration, SteamCMD downloads into the shared volume, schedule, backups, RCon. The only service that mounts the secrets volume. |
| `server` | The runner (`runner/`): a small script whose only job is to own the `DayZServer` process. It publishes the game ports. |

The manager starts and stops the game through the runner's HTTP API on port 8090, which is
reachable only inside the compose network and authenticated with a token both sides keep in the
data volume. The game's output reaches the Console through the runner's event stream. The runner
also reports the game process's CPU load (sampled every 5 seconds from `/proc`), its resident
memory, the container's memory limit and the CPU count. RCon goes from the manager to the
`server` container directly and is never published.

- **Manager updates leave the game running.** A restarted manager takes the running server over:
  same start time, RCon reconnects, crash recovery continues. Stopping the manager never stops
  the game; only Stop, Restart and planned restarts do.
- **The runner image rarely changes**: Node and the game's runtime libraries, nothing else.
  Rebuilding the manager does not touch it. Only changes under `runner/` restart the game.
- **Stopping the `server` container** (also `docker compose down`, which stops it before the
  manager) announces the shutdown to the manager, which stops the game as on Stop (see
  [Stopping](#stopping)). If the game still runs after a minute, the runner sends SIGTERM itself,
  and SIGKILL only 10.5 minutes after the shutdown began, half a minute after the manager's own
  kill, so it acts alone only when the manager is gone. `stop_grace_period` is 11 minutes. Once
  the runner is back, the manager decides as on boot whether to start the server.
- **While the runner does not answer**, the status shows **Unreachable** and start and stop fail
  with that message. When the answer to a start gets lost although the runner started the game,
  or the runner already runs one, the manager asks the runner and takes that game over.
- **Container logs** are rotated by Docker, at most five files of 10 MB per container. The game's
  output is in the `server` container's log only; the manager's log has the manager and SteamCMD.

## Volumes

Everything an instance owns lives in its data volume, mounted at `/data` in both containers.
The manager's own secrets live in a second volume, `/secrets`, that only the `manager` service
mounts, so the game process, which runs mods and their scripts, cannot read them.

### Reference: files of an instance

| Path | Contents |
| --- | --- |
| `/secrets/secrets.json` | Accounts from the setup wizard: Steam account, Steam Web API key, in-game admin password. Never exported, never sent to the browser. Its existence means the setup is done. Keys this version does not know are ignored when it is read. |
| `/secrets/users.json` | The users: name, role, a salted scrypt hash of the password, when created and last signed in, and a session counter. For the built-in owner only the last sign-in and the counter. Never exported. |
| `/secrets/session-key` | Signs the login cookies. |
| `/secrets/hooks.json` | The hooks, see [Hooks](hooks.md). Kept here because their URLs carry tokens. Never exported; URLs and secrets are never sent to the browser. |
| `instance.yaml` | Settings of this installation: name, player limit, join password, automatic start, launch arguments, restarts, messages, updates, backups, logs to keep. Never exported. Keys this version does not know are ignored when it is read and are gone from the file with the next save. |
| `content/content.yaml` | What the server is: mission, mods, server mods, `serverDZ.cfg` entries. |
| `events.jsonl` | Event history, the newest 2000 events. |
| `metrics.jsonl` | One sample a minute of players, CPU load and memory, seven days. |
| `players.json` | Players who have been on the server, see [Players](players.md). |
| `crashes/` | Crash reports, the newest 10, see [Logs and monitoring](logs-and-monitoring.md#crash-reports). |
| `packages/` | Config packages: the history of the configuration and the exports. |
| `backups/` | World backups, see [Backups and config packages](backups-and-config-packages.md). |
| `server/` | The DayZ server installation, including Workshop downloads, the mission folders `mpmissions/` and `profiles/`. The mission and `profiles/` files are edited in place, see [Files](config-files-and-economy.md#files). |
| `steamcmd/`, `home/` | SteamCMD and its home folder. |
| `runner-token`, `rcon-password` | Secrets the two containers share by design, created on first start. `RCON_PASSWORD` replaces the second. |

### Instance and content

The settings are split on purpose:

- **Instance** (`instance.yaml`, `/secrets`): what differs between a test and a production
  server, such as the name, passwords and restart times. It never leaves the instance.
- **Content** (`content/`): what the server is, such as the mission, the mods and the
  `serverDZ.cfg` entries. Config packages carry it, together with the mission folder and the
  `profiles/` config files, from one instance to another, see
  [Backups and config packages](backups-and-config-packages.md#config-packages).

`launchArgs` in `instance.yaml` has no field in the UI. It defaults to `-adminlog`, `-dologs` and
`-freezecheck`; the kill feed of the [hooks](hooks.md#kill-feed) needs `-adminlog`.

## What a start does

Every start, whether from the Start button, a planned restart or crash recovery, runs these steps:

1. Delete old logs and dumps, before anything else, so a volume that logs have filled up gets room
   again, see [Logs and monitoring](logs-and-monitoring.md#log-files).
2. Install or update the server and the mods through SteamCMD, as the update settings say.
   Missing mods and a missing server are always downloaded. A game update leaves the current
   mission folder as it was, see [Files](config-files-and-economy.md#files). Mod updates that
   were [downloaded ahead](configuration.md#updates) while the previous run went on are found
   on disk already; the `updated` event names them now, with the start that loads them.
3. Mirror each mod into the server folder as `@<folder name>`, with every path in lowercase
   (the Linux server cannot resolve mixed-case mod files), copy its signing keys to `keys/`, and
   remove `@` folders of mods that are no longer in the list.
4. Run the [config check](config-files-and-economy.md#config-check) and log its result. It does
   not stop the start.
5. Write `serverDZ.cfg` and `beserver_x64.cfg`, then launch the game through the runner.

Changes to the configuration therefore take effect with the next start; while the server runs,
the UI shows a **Restart needed** badge next to the server controls. The state is **Starting** from launch until RCon
answers, at most three minutes; players can join from then on. When RCon does not connect, the
reason is logged once per run, a wrong password for instance.

Once RCon has answered in a run, a running server whose RCon stays lost for a minute shows as
**Not responding** (status field `unresponsiveSince`), with one event when that begins and one when
it answers again. This only reports: the game's own `-freezecheck` and the crash recovery deal with
a frozen game.

The game can write to the data volume, so the manager reads what it finds there with care: it
never follows a symbolic link below `profiles/` or the mission, and it deletes only files inside
the server folder.

## Stopping

A stop saves the world first; a hard kill while the game saves can corrupt it. Both RCon
`#shutdown` and SIGTERM make the game save and exit, usually within about 12 seconds; the log then
ends with `Termination successfully completed`. So the manager asks through RCon (SIGTERM at once
when RCon is not connected), sends SIGTERM as a second clean request if the game still runs a
minute later, and SIGKILL only when it still runs 10 minutes after the stop began. A kill is
recorded as a `killed` event. A large world can take minutes to save, so the state can read
**Stopping** for a while.

## Events

Everything that happens to the server goes through one event source (`src/events.ts`): the
Activity card on the Overview, the manager log and the [hooks](hooks.md) all receive the same events.

Kept in the history: starts, stops, restarts, crashes, failed starts, kills at the end of a stop,
a server that stops responding and responds again, updates, failed updates, backups, restores,
config package imports, low disk space, and the admin actions kick, ban, unban and wipe. Each event caused by a request names its user, see
[Users and roles](users-and-roles.md#audit). Players joining, leaving and dying are not kept;
hooks can subscribe to them separately.

Every other change a user makes through the manager is a `changed` event, one sentence that says
what changed but never a value (no setting, password, key or hook URL). The sentences are built in
`src/http/changes.ts` and the routes:

| Change | Sentence |
| --- | --- |
| Instance settings saved | `Server settings changed: restarts, join password` (the settings that changed) |
| Content saved | `Mods added: CF, Dabs Framework; mods removed: …; mod order changed; server mods added: …; mission set to …; game settings changed` (the parts that apply; `mod details changed` when only a title or requirement was refreshed) |
| Config file saved, deleted | `File saved: <path>`, `File deleted: <path>` |
| Economy files | `Economy file added: <folder>/<name>`, `Economy file added from <mod>: <name>`, `Economy file removed: <folder>/<name>`, `Economy folder <from> moved to <folder>`, `Vanilla types added: <count> in <file>` |
| RCon command from the console | `RCon command: <command>`, on one line and cut to 100 characters; a `#login` or any command mentioning a password as `RCon command: <first word> (arguments hidden)` |
| Restart with countdown | `Restart planned in <n> minutes`, `Planned restart cancelled` |
| Backups | `Backup uploaded: <name>`, `Backup deleted: <name>` |
| Config packages | `Config package created: <name>`, `Config package deleted: <name>` |
| Players | `Whitelist changed: 2 added, 1 removed`, `Whitelist switched on`/`off`, `Priority queue changed: 1 added` |
| Hooks | `Hook added: <name>`, `Hook changed: <name>` (`<old>, now <new>` when renamed), `Hook removed: <name>` |
| Users | `User <name> added as <role>`, `User <name>: role set to <role>, password reset`, `User <name> removed`, `Own password changed` |
| Accounts | `Accounts changed: Steam account set, Steam Web API key removed, admin password set` (the entries given) |

A save that changes nothing records nothing. Not recorded: sign-ins and sign-outs, messages to
players, staging or discarding a config package import, hook tests and the
first-run setup.

When the history cannot be written, for instance on a full disk, it lives on in memory and the
hooks still get every event; the write failure is logged once.

## Restarts

Every planned restart goes through one coordinator (`src/maintenance/`): fixed times, game and mod
updates and manual restarts merge into one plan with in-game warnings. Nothing else restarts the
server on a schedule. How it behaves is described under
[Configuration](configuration.md#restarts).

## SteamCMD

SteamCMD gets its commands as a script file in the manager's temporary folder, readable only by
the manager and deleted after the run, never as command line arguments: SteamCMD splits its
arguments at every `+`, so a password like `x +quit` would turn into commands.

- Account names are checked against Steam's rules (3 to 64 letters, digits or `_`). Passwords
  with `"` or control characters cannot be passed and are refused.
- SteamCMD never waits for input: with Steam Guard on, the login fails at once.
- A run that prints nothing for too long is stopped with a message saying so: 3 minutes for a
  login check, 5 for the update check, 60 for downloads, since a Workshop item prints nothing
  until it is complete.
- SteamCMD installs itself on first use. A failed or incomplete download leaves nothing behind
  and is retried cleanly the next time.
