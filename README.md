# DayZ Server Manager

Runs a DayZ server on Linux in Docker and manages it through a web UI:
install and update through SteamCMD, start and stop, crash recovery, planned restarts for the
schedule and for game and mod updates with in-game warnings, RCon, world backups, an event
history with Discord notifications, a config editor, per-mod economy files, config checks
and config packages to carry a tested setup from one instance to another.

One instance is two containers that share one data volume. The images contain no server content.

## Quick start

1. Start the instance:

   ```sh
   docker compose up -d --build
   ```

2. Open <http://localhost:8080> and follow the setup wizard: manager password, Steam account,
   optionally a Steam Web API key, server name and passwords.
3. The server installs and starts; the Overview shows the progress.
   Connect in game to `127.0.0.1:2302`.

Everything the wizard asks for can be changed later under Config → General and Config → Accounts.

To update the manager later, run the same `docker compose up -d --build`: only the manager
container is recreated and the game keeps running.

### Settings in `.env`

All optional; copy `.env.example` to `.env` to change one. They are what Docker needs before the
containers exist.

| Variable | Default | What |
| --- | --- | --- |
| `UI_PASSWORD` | unset | The manager password. **Set it for a server that is reachable from the internet**: until the wizard is finished, the first visitor of the UI chooses the password. With it set, the UI asks for it before the wizard and cannot change it. |
| `INSTANCE` | `dayz` | Name of the instance, used for the containers and the data volume. |
| `SERVER_PORTS` | `2302-2305` | Published UDP range of the game; players connect to the first port. |
| `QUERY_PORT` | `27016` | Steam query port. |
| `UI_PORT` | `8080` | Local port of the UI (`compose.override.yaml`). |
| `TZ` | `Europe/Berlin` | Time zone of the restart times. |
| `RCON_PASSWORD` | random | RCon is only used between the two containers; left empty, one is created and kept in the volume. |

A second instance on the same machine gets its own env file with another `INSTANCE`,
`SERVER_PORTS`, `QUERY_PORT` and `UI_PORT`: `docker compose --env-file .env.second up -d`.

## Two containers

| Service | What it does |
| --- | --- |
| `manager` | Web UI and API, config, SteamCMD downloads into the shared volume, schedule, backups, RCon. |
| `server` | The runner (`runner/`): a small script whose only job is to own the `DayZServer` process. It publishes the game ports. |

The manager starts and stops the game through the runner's HTTP API, which is reachable only
inside the compose network and authenticated with a token both sides keep in the volume. Game
output reaches the Console through the runner's event stream. RCon goes from the manager to the
`server` container directly and is never published.

- **Manager updates leave the game running.** A restarted manager takes the running server over:
  same start time, RCon reconnects, crash recovery continues. Stopping the manager never stops the
  game; only Stop, Restart and planned restarts do.
- **The runner image rarely changes**: Node and the game's runtime libraries, nothing else.
  Rebuilding the manager does not touch it.
- **Stopping the `server` container** (also `docker compose down`, which stops it before the
  manager) announces the shutdown to the manager, which shuts the game down cleanly through RCon.
  If the game still runs after 30 s, the runner sends SIGTERM, after another 30 s SIGKILL. Once the
  runner is back, the manager decides as on boot whether to start the server.
- While the runner does not answer, the status shows **Unreachable** and start and stop fail with
  that message.

## How an instance is organised

Everything an instance owns lives in its data volume (`/data`):

| Path | What |
| --- | --- |
| `instance.yaml` | Settings of this installation: name, player limit, join password, restarts, updates, notifications. Never exported. |
| `secrets.json` | Accounts from the setup wizard: Steam account, Steam Web API key, in-game admin password and a salted scrypt hash of the manager password. Only the manager can read it; never exported, never sent to the browser. Its existence means the setup is done. |
| `session-key` | Signs the login cookies. Replaced when the manager password changes, which signs every browser out. |
| `events.jsonl` | Event history: starts, stops, restarts, crashes, updates, backups, restores, imports. The newest 500. |
| `content/content.yaml` | What the server is: mission, mods, `serverDZ.cfg` entries. |
| `content/files/` | Our versions of mission files (`mpmissions/<mission>/...`). Only what differs from a plain installation. |
| `applied-files.json` | The mission files the last start copied onto the server. |
| `packages/` | Config packages: the history of the configuration, and the exports. |
| `backups/` | World backups: world state, mod data and access lists, see below. |
| `server/` | The DayZ server installation, including Workshop downloads and `profiles/`. |
| `runner-token`, `rcon-password` | Secrets the two containers share, created on first start. `RCON_PASSWORD` replaces the second. |

Before each start the manager copies `content/files/` over the installation, deletes the mission
files a previous start copied that have left the content since, and writes `serverDZ.cfg`.
Changes therefore take effect with the next restart.

### Config files

Config → Files shows the server's configuration as one tree, with paths relative to the
server folder. It holds two areas, each with one source of truth:

- **The current mission** (`mpmissions/<mission>/`): every file of the mission, whether it is in
  the content or only in the installation. A file reads as the content's version, else the installed
  one. Saving puts it into the content, which protects the edit against game updates. Deleting
  removes it from the content and from the installation.
- **`profiles/`**: the files on the server are the truth, since mods write there at runtime
  (roles assigned in game, generated default configs). The manager reads, writes and deletes them
  in place and keeps no copy.

Runtime data is not shown: the world state folders `storage_*` and logs and dumps
(`.log`, `.RPT`, `.ADM`, `.mdmp`). Other mission folders are not shown either.

### Mods

Mods are added on the Mods page by pasting a Steam Workshop link or ID, of a mod or of a
collection. The manager looks the items up through Steam's public Workshop API, drops anything
that is not a DayZ item and derives each folder name from the title. The order of the list is the
load order. With a Steam Web API key set, the Workshop can be searched on the Mods page and each mod
records the Workshop items it requires: adding a mod adds the mods it requires in front of it,
and the list and the config check warn when one of them is missing or loaded later.

### Restarts and updates

One coordinator owns every planned restart, so restarts never overlap or loop:

- **One plan at most.** The fixed restart times, update restarts and manual restarts with
  countdown merge into a single planned restart: the earliest time wins and the in-game warnings
  name every reason (`{reason}` in the warning text). A scheduled time is skipped when the server
  was restarted less than 30 minutes before it.
- **Warnings** go out through RCon at the configured minutes, one message per threshold. An empty
  server is restarted right away for an update or a manual restart; the schedule keeps its time.
- **Update checks** ask Steam every `updates.checkMinutes` for the latest server build and mod
  versions. With `updates.game` / `updates.mods` on, such updates are installed on every start
  and a found update plans a restart after `updates.restartDelayMinutes`. With them off, updates
  are only reported and can be applied on request. Missing mods and a missing server are always
  downloaded at the next start; a newly added mod plans no restart on its own.
- **No loops.** An update that is still reported after the restart meant to install it is not
  planned again until Steam reports a newer version or it is applied by hand. Cancelling a plan
  skips its updates the same way, and its scheduled time.
- Start, stop and restart in the UI act at once and drop the plan. While the server is stopped,
  nothing is planned.

The Overview shows the planned restart with its reasons, the update state and the event history.

The state is `starting` from launch until RCon answers (players can join then), at most three
minutes.

### Events and notifications

Starts, stops, restarts, crashes, updates, failed updates, backups, restores and package imports
are kept in the event history. With `notifications.discordWebhook` set, the event types listed in
`notifications.events` are also posted to that Discord channel.

### World backups

A backup is one `.tar.gz`, independent of the mission folder's name:

```
backup.json          manifest, first entry: format, createdAt, reason, live, instance,
                     mission, gameBuild, mods, parts
world/storage_<n>/…  every storage_* folder of the current mission: world, players, mod data
profiles/…           mod data and config, without logs and dumps
access/…             ban.txt, whitelist.txt, priority.txt, battleye/bans.txt, those that exist
```

- **Reasons**: `restart` (a planned restart, with `backup.onRestart`), `manual`, `before-restore`
  and `upload`. `live` marks a backup taken while the game was running, so files may have been
  mid-write; restart backups are taken with the game stopped.
- **Retention**: `backup.keep` counts only the automatic ones (`restart`, `before-restore`). Manual
  and uploaded backups stay until deleted.
- **Upload**: the archive is streamed to disk and every entry is checked before anything is
  unpacked: only the layout above, no absolute paths, no `..`, no links or special files, within
  size limits. It is then listed as `upload`, its other fields kept. An archive without a valid
  `backup.json` is listed as invalid and can only be deleted.
- **Restore** is one operation with a choice of the parts the backup contains: `world` (world and
  players), `profiles` (mod data), `access` (bans and whitelist). A running game is stopped
  cleanly, the current state is saved as a `before-restore` backup, the parts are restored, and the
  game starts again only if it ran and the restore succeeded. After a failure the safety backup
  holds the previous state.
  - `world` replaces the current mission's `storage_*` folders. It is refused when the backup is
    from another map (the part of the mission name after the last dot); another mission folder on
    the same map is fine.
  - `profiles` replaces each top-level entry of the backup's `profiles/` as a whole and leaves the
    other entries alone.
  - `access` overwrites the lists.

### Config packages

A package carries the whole configuration:

```
manifest.json   first entry: format, createdAt, label, instance, managerVersion, gameBuild,
                mission, mods. Missing in packages of older versions, whose origin is unknown.
content.yaml    mission, mods, serverDZ.cfg entries
files/…         laid out like the server folder: the content's mission files and a snapshot of
                the profiles/ config files as they are on the server
```

On the Export / Import page, export one on a dev instance and import it on production. Uploads
are checked entry by entry like backups. The preview shows what applying would change: the
mission, added and removed mods and a changed load order, each serverDZ.cfg entry with its old and
new value, the mission files added, changed and removed, and the `profiles/` files added and
changed; a changed text file can be compared side by side. A different game build is pointed out.

`profiles/` mixes configuration with data that belongs to the instance, such as player files,
admin lists and mod databases. Of its files only the chosen ones are taken over, by default the
added ones; files the package does not contain are never removed. Mission files and settings are
always applied as a whole.

Applying is one operation: a running game is stopped cleanly, the current configuration is saved
to the history as `before-import`, the package applied and the game started again. When the
mission changes to another folder on the same map, "Keep the current world" moves the `storage_*`
folders to the new mission folder if it has none; on another map the world stays where it is.
Keys of `content.yaml` this version does not know are ignored, so packages of older and newer
versions stay importable.

### Logs

The game and mods write logs and dumps on every start: `.RPT`, `.ADM`, `.log` and `.mdmp` in
`profiles/`, and an `error_*.log` in the server folder. Before each start the manager deletes the
older ones: of every kind of file (the same name with other numbers), the newest `keepLogs`
(Config → General, default 20) stay, by modification time.

### Economy files

Mods bring their own loot, event and spawnable-type tables. Instead of pasting them into the
mission's `db/types.xml`, Config → Economy stores each mod's files in the mission
folder `mods/<mod name>/` and registers them in `cfgeconomycore.xml`, which stays the single
source of truth. A folder belongs to a mod only by that name; there is no other link.

The section shows every registered file in one list, filtered by group, by the type the file is
loaded as and by name. A group is a mod of the mod list, also one without files yet, or any other
registered folder. With a mod selected, the XML files it ships in its Workshop download are
offered to add with one click; other files can be uploaded from the PC into the selected group.
The file type is read from the file's root element. Files the game cannot load separately, above
all `cfgeventspawns.xml`, are not added; the section names the mission file to merge them into by
hand. A folder that is not a mod's folder, for instance one a mission brings along, can be moved
into a mod's folder as a whole: its files are taken over into the content, registered under
`mods/<mod name>/` in their order and with their types, and the old folder and its `<ce>` block
are removed. Nothing moves when a file of the same name is already there.

The section also compares the mission with the stock missions SteamCMD installs with the server
(Chernarus, Livonia, Sakhal, Nasdara, except the instance's own mission), so the comparison
always matches the installed game version. It can add the loot types a game update introduced
as a new economy file under `vanilla/`. The stock tables also contain entries the game itself
ignores; comment those out, and the comparison treats them as deliberately left out.

### Checks

Two checks in the Checks card on the Overview, both read-only:

- **Config files**, as the server will run with them: XML and JSON syntax of the mission and of
  `profiles/`, every file registered in
  `cfgeconomycore.xml` exists in exactly that spelling and matches its type, loot types defined
  more than once, usage, value, category, tag and user flags that `cfglimitsdefinition.xml` or
  `cfglimitsdefinitionuser.xml` do not define, a shutdown message in `db/messages.xml` that would
  collide with the scheduled restarts, mods that load before a mod they require or require one
  that is not in the list. Runs before every start as well.
- **Last server start**: what the game itself reported in its `.RPT` log, grouped. Unknown
  classes, missing presets, unknown usage flags and files it failed to read all show up here.

## Deploying

Any Docker host works. With Coolify: build pack Docker Compose, file `compose.yaml`, set
`UI_PASSWORD` and whatever else from `.env.example` differs from the defaults, give the `manager`
service a domain on port `8080` and open the
UDP range of `SERVER_PORTS` and the UDP `QUERY_PORT` in the firewall. The game ports are
published by the `server` service.

## Development

```sh
npm install
npm test
npm run typecheck
npm run dev      # UI with hot reload against the running manager container
```

Backend: TypeScript on Node 24 with Fastify, in `src/`. UI: React with Vite, in `ui/`.
Runner: one dependency-free JavaScript file with JSDoc types, `runner/runner.mjs`, with its own
Dockerfile; `npm test` and `npm run typecheck` cover it.
The API contract is `src/shared/types.ts`, the config schema `src/config/schema.ts`.

Linux specifics the manager takes care of: mod files must be lowercase, and the BattlEye
config is `beserver_x64.cfg` in lowercase. Archives are written and unpacked with GNU tar, which
the manager image contains; the manager checks every entry itself before unpacking.

## License

[MIT](LICENSE)
