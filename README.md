# DayZ Server Manager

Runs a DayZ server on Linux in Docker and manages it through a web UI:
install and update through SteamCMD, start and stop, crash recovery, planned restarts for the
schedule and for game and mod updates with in-game warnings, RCon, players with bans, whitelist,
priority queue and scheduled messages, world backups and wipes, an event history, hooks to Discord
and other web services with a kill feed and a live status message, crash reports, a log file viewer, performance charts, a config editor, per-mod economy files, config checks and config
packages to carry a tested setup from one instance to another.

One instance is two containers that share one data volume; a second volume holds the manager's own
secrets. The images contain no server content.

## Quick start

1. Start the instance:

   ```sh
   docker compose up -d --build
   ```

2. Open <http://localhost:8080> and follow the setup wizard: the owner's name and password, Steam
   account, optionally a Steam Web API key, server name and passwords. **Without `UI_PASSWORD`,
   whoever opens the UI first becomes the owner.** On a server that is reachable from the internet,
   set `UI_PASSWORD` before the first start (see below).
3. The server installs and starts; the Overview shows the progress.
   Connect in game to `127.0.0.1:2302`.

Everything the wizard asks for can be changed later under Config → Game settings and Config → Accounts;
more users are added under Config → Users.

To update the manager later, run the same `docker compose up -d --build`: only the manager
container is recreated and the game keeps running.

### Settings in `.env`

All optional; copy `.env.example` to `.env` to change one. They are what Docker needs before the
containers exist.

| Variable | Default | What |
| --- | --- | --- |
| `UI_PASSWORD` | unset | The password of the built-in owner `owner` (see [Users and roles](#users-and-roles)). **Set it for a server that is reachable from the internet**: without it, the first visitor of the UI becomes the owner in the setup wizard. With it set, `owner` signs in before the wizard. Changing it signs every user out. |
| `INSTANCE` | `dayz` | Name of the instance, used for the containers and the volumes. |
| `SERVER_PORTS` | `2302-2305` | Published UDP range of the game; players connect to the first port. |
| `QUERY_PORT` | `27016` | Steam query port. |
| `UI_PORT` | `8080` | Local port of the UI (`compose.override.yaml`). |
| `TZ` | `Europe/Berlin` | Time zone of the restart times. |
| `RCON_PASSWORD` | random | RCon is only used between the two containers; left empty, one is created and kept in the volume. At most 32 ASCII characters without spaces, since BattlEye ignores longer passwords; the manager refuses to start with another one. |
| `TRUST_PROXY` | unset | The reverse proxies whose `X-Forwarded-For` tells the client's address, which the login limit counts by. A number trusts that many proxies (`1` behind a single one, such as Coolify's), else a list of addresses or ranges. Unset, every request counts as coming from the proxy. Never set it when the manager can also be reached without the proxy. |
| `COOKIE_SECURE` | unset | `true` marks the session cookie `Secure` always. Unset, it is marked when the proxy reports HTTPS in `X-Forwarded-Proto`. |

A second instance on the same machine gets its own env file with another `INSTANCE`,
`SERVER_PORTS`, `QUERY_PORT` and `UI_PORT`: `docker compose --env-file .env.second up -d`.

## Two containers

| Service | What it does |
| --- | --- |
| `manager` | Web UI and API, config, SteamCMD downloads into the shared volume, schedule, backups, RCon. The only one to mount the secrets volume. |
| `server` | The runner (`runner/`): a small script whose only job is to own the `DayZServer` process. It publishes the game ports. |

The manager starts and stops the game through the runner's HTTP API, which is reachable only
inside the compose network and authenticated with a token both sides keep in the volume. Game
output reaches the Console through the runner's event stream. The runner also reports the game
process's CPU load (sampled every 5 s from `/proc`) and resident memory, the container's memory
limit and the CPU count (`GET /stats`). RCon goes from the manager to the `server` container
directly and is never published.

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
  that message. When the answer to a start gets lost although the runner started the game, or the
  runner already runs one, the manager asks the runner and takes that game over.
- Both containers log to Docker with rotation, at most five files of 10 MB each. The game's output
  is in the `server` container's log only; the manager's log has the manager and SteamCMD. After
  a manager restart the Console's live log replays recent game output with the times it was written.

## How an instance is organised

Everything an instance owns lives in its data volume (`/data`), which both containers mount, except
the manager's own secrets. Those are in a second volume (`/secrets`) that only the `manager`
service mounts, so the game process, which runs mods and their scripts, cannot read them:

| Path | What |
| --- | --- |
| `/secrets/secrets.json` | Accounts from the setup wizard: Steam account, Steam Web API key, in-game admin password. Never exported, never sent to the browser. Its existence means the setup is done. Keys this version does not know are dropped when it is next saved. |
| `/secrets/users.json` | The users: name, role, a salted scrypt hash of the password, when created and last signed in, and a session counter. For the built-in owner only the last sign-in and the counter. Never exported. |
| `/secrets/session-key` | Signs the login cookies. |
| `/secrets/hooks.json` | The hooks, see below. Here because their URLs carry tokens. Never exported, URLs and secrets never sent to the browser. |
| `instance.yaml` | Settings of this installation: name, player limit, join password, restarts, messages, updates, backups. Never exported. Keys this version does not know are dropped when it is read and are gone from the file with the next save. |
| `events.jsonl` | Event history: starts, stops, restarts, crashes, failed starts, updates, backups, restores, imports, kicks, bans, unbans, wipes, low disk space. The newest 500. |
| `metrics.jsonl` | One sample a minute of players, CPU load and memory, seven days, see below. |
| `players.json` | Players who have been on the server, see below. |
| `crashes/` | Crash reports, the newest 10, see below. |
| `content/content.yaml` | What the server is: mission, mods, `serverDZ.cfg` entries. |
| `content/files/` | Our versions of mission files (`mpmissions/<mission>/...`). Only what differs from a plain installation. |
| `applied-files.json` | The mission files the last start copied onto the server. |
| `packages/` | Config packages: the history of the configuration, and the exports. |
| `backups/` | World backups: world state, mod data and access lists, see below. |
| `server/` | The DayZ server installation, including Workshop downloads and `profiles/`. |
| `runner-token`, `rcon-password` | Secrets the two containers share by design, created on first start. `RCON_PASSWORD` replaces the second. |

Before each start the manager deletes old logs (see below), copies `content/files/` over the
installation, deletes the mission files a previous start copied that have left the content since,
and writes `serverDZ.cfg`. Changes therefore take effect with the next restart. The game can write
to the data volume, so the manager reads what it finds there with care: it never follows a
symbolic link below `profiles/` or the mission, and it deletes only files inside the server folder.

### Users and roles

Everyone signs in with a name and a password. Each user has one role; each role may do everything
the one above it may:

| Role | May |
| --- | --- |
| `moderator` | Read the Overview, the live log, the log files and the performance; everything on the Players page: messages to one player or to everyone, kicks, bans and unbans, the whitelist and its switch, the priority queue. No RCon commands, no start or stop. |
| `admin` | Also start, stop and restart the server, plan restarts, updates, RCon commands, mods, every Config section but Accounts and Users, hooks, backups, wipes, export and import, crash reports. |
| `owner` | Also Config → Accounts (Steam account, Steam Web API key, in-game admin password) and Config → Users. |

The table is `src/shared/roles.ts`; the manager enforces it on every request and the UI shows only
what the role may do. Every `/api` route declares who may use it, and the manager refuses to start
with a route that does not. A refused request is answered with `403`.

- **Built-in owner**: with `UI_PASSWORD` set there is an owner named `owner` whose password is that
  variable. It is not stored, cannot be changed or removed in the UI, and exists besides the stored
  users. The name `owner` is reserved for it.
- **First visitor becomes owner**: without `UI_PASSWORD`, the setup wizard's first step creates the
  first owner. Until then anyone who reaches the UI can do that, so set `UI_PASSWORD` on a server
  that is reachable from the internet before the first start.
- **Names** are 3 to 32 characters, `a-z`, `0-9`, `.`, `_` and `-`, compared ignoring case and kept
  in lowercase. **Passwords** are at least 10 characters.
- There is always an owner: the last one cannot be demoted or removed, and nobody can demote or
  remove themself.
- A new password or role, and removing a user, ends that user's sessions in every browser. "Sign
  out everywhere" in the user menu ends only the own sessions. A session lasts 30 days.
- Lost access: set `UI_PASSWORD` and sign in as `owner`. Before removing `UI_PASSWORD`, make sure
  a stored user is owner.

**Audit**: every event a request causes names its user as `by`, in the history (shown as
"· by name") and in the hooks (`data.by`, a "By" field in Discord). What the manager does on its
own, such as scheduled restarts, crash recovery and update checks, names nobody; so does a restart
planned with a countdown, which the restart coordinator carries out.

API: `POST /api/login` with `{ name, password }`; `GET /api/session` answers
`{ user: { name, role, builtIn } | null, setupRequired, builtInOwner }`; `POST /api/logout`;
`POST /api/logout/all` ends the caller's sessions; `PUT /api/account/password` with
`{ current, next }` changes the own password (not for the built-in owner). For owners:
`GET /api/users`, `POST /api/users` with `{ name, role, password }`, `PUT /api/users/<name>` with
`{ role }` and/or `{ password }`, `DELETE /api/users/<name>`; each answers with the list.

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

Saving an XML or JSON file that is not well-formed is refused with the line and the problem
(`422`); the editor shows it and offers to save anyway, since some mods read files the strict
parsers reject.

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

The Overview shows the planned restart with its reasons, the update state, the performance and
the event history.

The state is `starting` from launch until RCon answers (players can join then), at most three
minutes. When RCon does not connect, the reason is logged once per run, a wrong password for
instance.

### Players

Everything that talks to players or acts on them is on the Players page; the API is under
`/api/players/`.

- **Online**: the `players` list over RCon every 15 seconds, kept current in between by the
  messages BattlEye sends when a player's GUID is verified and when a player leaves. A player
  counts as online once BattlEye has verified the GUID. Kick, ban and a message to one player check
  first that the slot still holds that player.
- **Known players** (`players.json`): every player seen joining or leaving, by BattlEye GUID, with
  the names used and the first and last time seen; the newest 5000. The manager keeps no IP
  addresses, there or anywhere else.
- **Bans** have one source, BattlEye's list in `battleye/bans.txt`. While RCon is connected they go
  through BattlEye (`bans`, `ban`, `addBan`, `removeBan`, then `writeBans`); while the server is
  stopped the file is read and written directly. A ban takes a BattlEye GUID or a Steam64 ID, which
  is converted; a player online is banned in his slot, which kicks him. IP bans are listed and can
  be removed, not created. An unban names the entry's number and its GUID or address, and is
  refused when the list has changed in between.
- **Whitelist** (`whitelist.txt`) and **priority queue** (`priority.txt`) are the game's own files,
  edited in place. Whitelist entries are the 44-character player ID from the admin log (URL-safe
  base64 of the SHA-256 of the Steam64 ID); a Steam64 ID is converted and kept at the start of the
  entry's `//` comment, so the list can show it. Other lines, such as the stock header, stay. The
  switch "Only whitelisted players can join" is the `enableWhitelist` entry of `serverDZ.cfg`.
  The priority queue is Steam64 IDs separated by `;`. `GET /api/players/whitelist` answers
  `{ enabled, entries }`; `PUT /api/players/whitelist/enabled` with `{ enabled }` sets the switch.
- **Messages** (`messages` in `instance.yaml`, Config → Messages): a welcome sent to each player who
  joins, to that player alone, and recurring messages to everyone every so many minutes counted
  from the server start. A recurring message is skipped while nobody is online and while a planned
  restart is closer than its last warning.

Every in-game text, restart warnings included, goes through one sender: it fills in `{players}`,
`{maxPlayers}`, `{serverName}` and `{nextRestart}` (HH:MM, `-` without a plan), and cuts the text to
one line of 200 characters. `{minutes}` and `{reason}` belong to restart warnings, `{name}` to the
welcome.

### Crash recovery

While the server is wanted (started and not stopped on purpose), the manager keeps it running:

- A crash is restarted after 10 seconds.
- A start nobody waits for that fails, on boot, after a crash or after a restart, is retried with a
  growing pause (10 s, 20 s, 40 s, up to 5 minutes) and recorded as `start-failed`.
- Crashes and failed starts count together: after five within ten minutes the manager stops
  trying and says so in one last event.
- A stop that fails while the game still runs leaves everything as it was: the game stays
  supervised and wanted.

### Events

Starts, stops, restarts, crashes, failed starts, updates, failed updates, backups, restores,
package imports, low disk space (`disk-low`, once until the space has recovered), and the admin
actions kick, ban, unban and wipe are kept in the event history, each with the user whose request
caused it (see [Users and roles](#users-and-roles)).
Players joining, leaving and dying are not. When the history cannot be written, for instance on a
full disk, it lives on in memory and the hooks still get every event; the write failure is logged
once.

### Hooks

Config → Hooks sends events to other services as they happen, through any number of hooks, each
with its own events. A hook can subscribe to every event type of the history and to
`player-joined`, `player-left` (from RCon) and `player-killed` (from the admin log, see below).

- **Discord** posts an embed to a Discord webhook: the event as title, its text, the user who
  caused it, a colour by severity (green good, amber warning, red failure, grey otherwise), the
  server name and the time. It never mentions anyone.
- **Webhook** posts JSON to any `http`/`https` URL, with `User-Agent: dayz-server-manager`:

  ```json
  { "event": "player-killed", "text": "Ann was killed by Bob with M4-A1 from 120 m",
    "at": "2026-12-01T12:00:00.000Z", "instance": "My Server",
    "data": { "victim": "Ann", "killer": "Bob", "weapon": "M4-A1", "distance": 120.46 } }
  ```

  `data` holds structured fields where there are any: `name` and `guid` of the player for joins,
  leaves, kicks and bans, `scope` for a wipe, `backup` and `parts` for a restore, `build` or `mods`
  for an update, and `by`, the user whose request caused the event. Never an IP address. With a secret set, `X-Signature-256: sha256=<hex>` is the
  HMAC-SHA256 of the raw body with the secret.
- **Delivery**: each hook has its own queue (the oldest of more than 100 waiting requests is
  dropped) and sends one request at a time, with a 10 s timeout and up to three attempts: again
  after no answer, a 5xx, or a 429 after the time it asks for. Redirects are not followed. The
  list shows each hook's last delivery since the manager started, and "Send test" sends a test
  event (`"event": "test"`) through the normal path.
- **Live status message** (Discord): one message the manager creates and then edits, at most once
  a minute and only when it changed: the server name, state, players, game build and the next
  planned restart with its reasons. When the message was deleted in Discord, a new one is created.
  Its id is kept with the hook; a new URL starts a new message. Stopping the manager sends nothing.
- **Kill feed**: while a hook subscribes to `player-killed`, the manager follows the newest
  admin log (`profiles/*.ADM`, written with `-adminlog`) of the running server every 5 seconds for
  player deaths: killed by a player (with weapon and distance), killed by infected or animals,
  died otherwise, suicide. Positions and IDs are never sent. This is the only game log the manager
  parses.

API: `GET /api/hooks`, `POST /api/hooks`, `PUT /api/hooks/<id>` (left-out fields stay, an empty
`secret` removes it), `DELETE /api/hooks/<id>`, `POST /api/hooks/<id>/test`. A hook is returned
with the host of its URL and `secretSet`, never with the URL or the secret.

### Crash reports

When the game exits unexpectedly, the manager writes a crash report: one Markdown file in
`crashes/`, the newest 10 kept. It collects what is known, without interpreting it: time, uptime,
exit code or signal, game build, mission, the mods with their Workshop ids, the last 300 lines of
that run's server log (`profiles/*.RPT`), that run's crash log if the game wrote one, and the names
of the dump files written during the run. The Crashes card on the Overview lists them, to copy as
text or to download (`GET /api/crashes`, `/api/crashes/<name>`, `/api/crashes/<name>/download`).

### World backups

A backup is one `.tar.gz`, independent of the mission folder's name:

```
backup.json          manifest, first entry: format, createdAt, reason, live, instance,
                     mission, gameBuild, mods, parts
world/storage_<n>/…  every storage_* folder of the current mission: world, players, mod data
profiles/…           mod data and config, without logs and dumps
access/…             ban.txt, whitelist.txt, priority.txt, battleye/bans.txt, those that exist
```

- **Reasons**: `restart` (a planned restart, with `backup.onRestart`), `manual`, `before-restore`,
  `before-wipe` and `upload`. `live` marks a backup taken while the game was running, so files may
  have been mid-write; restart backups are taken with the game stopped.
- **Retention**: `backup.keep` counts only the automatic ones (`restart`, `before-restore`,
  `before-wipe`). Manual and uploaded backups stay until deleted.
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
- **Wipe** (`POST /api/world/wipe`) runs like a restore: a running game is stopped, the current
  state is saved as a `before-wipe` backup, and the game starts again. Without that backup nothing
  is deleted. In each `storage_*` folder of the current mission it deletes, by `scope`: `all` the
  whole folder, `world` everything but `players.db`, `players` only `players.db` (the characters).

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
`profiles/` and its subfolders, and an `error_*.log` in the server folder. First thing on each
start, before downloads and config, the manager deletes the older ones, so a volume that logs have
filled up recovers: of every kind of file (the same name with other numbers), the newest
`keepLogs` (Config → Backups and logs, default 20) stay, by modification time.

The Console has two parts: **Live**, the manager's log and the game's output as it happens
(`GET /api/logs/live`, Server-Sent Events), and **Log files**, the game's own logs: server logs
(`.RPT`), admin logs (`.ADM`), `script_*.log` and `crash_*.log` in `profiles/` and the
`error_*.log` files, newest first, those of the running server marked. Mods' own logs and dumps
are pruned like the others but not listed. A file opens at its end, earlier parts load on request
(whole lines, 256 KB at a time, up to 20,000 lines; the rest is in the download), and it can be
searched, ignoring case, for the first 500 matching lines. Bytes that are not UTF-8 show as `�`.
A file is named by its file name alone and accepted only while it is in the listing; links are
never followed. API: `GET /api/logs`, `/api/logs/<name>?before=<byte offset>&limit=<bytes>`,
`/api/logs/<name>/search?q=`, `/api/logs/<name>/download`.

### Performance

The Performance card on the Overview shows players, the game's CPU load (percent of one core, so
above 100 % with several cores busy) and its memory over the last hour, 24 hours or 7 days, and
the free space of the data volume. The manager samples once a minute into `metrics.jsonl`, keeps
seven days and compacts the file once a day; the longer ranges are averaged into fewer than 300
points (players at their highest). Gaps mean the server was stopped or the manager down. The
memory scale is the `server` container's memory limit, else the machine's memory. When free space
falls below 10 % or 5 GB, whichever is smaller, a `disk-low` event is recorded once, and again only
after the space has recovered. API: `GET /api/metrics?range=1h|24h|7d`.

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

### Config check

The Config check card on the Overview checks the **config files**, read-only, as the server will run
with them: XML and JSON syntax of the mission and of `profiles/`, every file registered in
`cfgeconomycore.xml` exists in exactly that spelling and matches its type, loot types defined
more than once, usage, value, category, tag and user flags that `cfglimitsdefinition.xml` or
`cfglimitsdefinitionuser.xml` do not define, a shutdown message in `db/messages.xml` that would
collide with the scheduled restarts, mods that load before a mod they require or require one
that is not in the list. Runs before every start as well.

### SteamCMD

SteamCMD gets its commands as a script file in the manager's temporary folder, readable only by
the manager and deleted after the run, never as command line arguments: SteamCMD splits its
arguments at every `+`, so a password like `x +quit` would turn into commands. Account names
are checked against Steam's rules (3 to 64 letters, digits or `_`); passwords with `"` or control
characters cannot be passed and are refused. SteamCMD never waits for input: with Steam Guard on,
the login fails at once. A run that prints nothing for too long is stopped with a message saying
so: 3 minutes for a login check, 5 for the update check, 60 for downloads, since a Workshop item
prints nothing until it is complete. SteamCMD installs itself on first use; a failed or
incomplete download leaves nothing behind and is retried cleanly the next time.

### Security

- Every response carries a Content Security Policy (scripts, styles and data from the manager
  only, images also from Steam's Workshop preview hosts, no framing), `X-Content-Type-Options:
  nosniff` and `Referrer-Policy: no-referrer`.
- Requests that change something are refused unless they come from the UI itself
  (`Sec-Fetch-Site: same-origin`, or a matching `Origin`). Clients that send neither, such as
  scripts, still need the session cookie.
- Wrong passwords are limited to 10 per client address in five minutes, and to 100 from all
  addresses together. A wrong name takes as long to refuse as a wrong password. Behind a reverse proxy, set `TRUST_PROXY` so the client's address
  counts, not the proxy's.
- Routes reachable without a session accept small request bodies only.
- Unexpected errors reach the browser as "Internal error"; the details are in the manager log.

## Deploying

Any Docker host works. With Coolify: build pack Docker Compose, file `compose.yaml`, set
`UI_PASSWORD`, `TRUST_PROXY=1` and whatever else from `.env.example` differs from the defaults,
give the `manager` service a domain on port `8080` and open the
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
The API contract is `src/shared/types.ts` and, for hooks, `src/shared/hooks.ts`; the config schema
is `src/config/schema.ts`.

Linux specifics the manager takes care of: mod files must be lowercase, and the BattlEye
config is `beserver_x64.cfg` in lowercase. Archives are written and unpacked with GNU tar, which
the manager image contains; the manager checks every entry itself before unpacking.

## License

[MIT](LICENSE)
