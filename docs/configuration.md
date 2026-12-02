# Configuration

The Config page holds every setting of the server. Its sections are grouped into **Server**
(Game settings, Restarts, Messages, Updates, Backups and logs, Hooks, Accounts, Users) and
**Content** (Files, Economy). This page covers the server settings and how planned restarts and
updates behave; the other sections have their own pages, linked below.

Each section has **Save** in its header, and **Discard** while it has unsaved changes. Saved changes that the game reads at
start take effect with the next start; while the server runs, a **Restart needed** badge next to
the server controls says so.

## Game settings

Config → Game settings is what players see of the server and what it runs.

- **Server**: Server name, Max players (1 to 127), Join password (empty means anyone can join),
  and **Start automatically**, which starts the server when the manager comes up and finds it
  stopped.
- **Mission**: the mission folder inside `mpmissions/`. A folder that is not installed is marked
  "(not found)".
- **serverDZ.cfg**: the entries of `serverDZ.cfg` as text, one `key = value;` per line. The
  manager writes `hostname`, `password`, `passwordAdmin`, `maxPlayers`, `steamQueryPort` and the
  mission itself from the other settings, so these cannot be set here. Comments are not kept and
  are refused, as is an entry set twice.

The mission and the `serverDZ.cfg` entries belong to the content, which config packages carry
from one instance to another; name, player limit, join password and automatic start stay with
the instance. See [Architecture](architecture.md#instance-and-content).

## Restarts

Config → Restarts sets the fixed restart times and the in-game warnings.

- **Times**: local times of the server (`TZ`). A time is skipped when the server started less
  than 30 minutes before it.
- **Warnings**: minutes before a planned restart at which the warning is sent, one message per
  threshold. Common values are offered with one click; **Other** adds any value up to a day.
- **Message**: the warning text. `{minutes}` and `{reason}` are replaced; the preview shows what
  players read. The [placeholders of in-game messages](#placeholders) work here too.

### How planned restarts work

One coordinator owns every planned restart, so restarts never overlap or loop:

- **One plan at most.** The fixed times, update restarts and manual restarts merge into a single
  planned restart. When a scheduled time falls within 30 minutes after an update or manual
  restart, both become one restart at the earlier time, and the warnings name every reason.
- **Warnings** go out through RCon at the configured minutes. An empty server is restarted right
  away for an update or a manual restart; the schedule keeps its time.
- **No loops.** An update that is still reported after the restart meant to install it is not
  planned again until Steam reports a newer version or it is applied by hand. Cancelling a plan
  skips its updates the same way, and its scheduled time.
- **Start, Stop and Restart** in the server controls act at once and drop the plan. While the
  server is stopped, nothing is planned.

The **Next restart** card on the Overview shows the plan with its reasons and a **Cancel** button.
Without a plan, **Restart in … min** with **Plan** schedules a manual restart with warnings.

## Messages

Config → Messages sends messages to players in game.

- **Welcome**: sent to each player who joins, to that player alone. Empty sends nothing. `{name}`
  is the player's name.
- **Recurring**: messages to everyone, each every so many minutes counted from the server start,
  each with its own switch. A recurring message is skipped while nobody is online and while a
  planned restart is closer than its last warning.

Messages to one player or to everyone right now are on the [Players](players.md) page.

### Placeholders

Every in-game text, restart warnings included, goes through one sender. It replaces these
placeholders and cuts the text to one line of 200 characters:

| Placeholder | Replaced with | Where |
| --- | --- | --- |
| `{players}` | Players online | Everywhere |
| `{maxPlayers}` | Max players | Everywhere |
| `{serverName}` | Server name | Everywhere |
| `{nextRestart}` | Time of the next planned restart, `HH:MM`, `-` without a plan | Everywhere |
| `{minutes}` | Minutes until the restart | Restart warning |
| `{reason}` | Reasons of the restart, such as "scheduled restart" or "game update" | Restart warning |
| `{name}` | The player's name | Welcome |

## Updates

Config → Updates controls game and mod updates.

- **Install automatically**: with **Game updates** or **Mod updates** on, such updates are
  installed on every start, and a new release found by the check plans a restart. With them off,
  updates are only reported.
- **Check every**: how often the manager asks Steam for the latest server build and mod
  versions, at least every 2 minutes.
- **Restart delay**: time between finding an update and the restart that installs it. For mod
  updates it counts from the end of their download, see below.

Mod updates are downloaded ahead, while the game keeps running: SteamCMD puts changed files next
to the ones the game has loaded instead of rewriting them. Only once the download is done (or has
failed) is the restart planned, with its countdown; the restart itself then has little left to
download and keeps the downtime short. A failed download is tried again during the restart, which
reports the failure. Game updates are not downloaded ahead, since SteamCMD updates the server
folder in place; a check that finds both plans one restart for both once the mods are downloaded.

A mod update counts as available until the running game has loaded it: also when it is already
downloaded, which the manager tells from the files (anything in the mod changed after the game
started), so this holds across a restart of the manager as well. Such a mod plans its restart at
the next check without downloading again. A cancelled restart skips its updates until a newer
version; a mod that was downloaded already simply loads with the next start.

Missing mods and a missing server are always downloaded at the next start, whatever the
switches say; a newly added mod plans no restart on its own and is not downloaded ahead.

The **Updates** card on the Overview shows the installed and the latest game build and the mods
with updates; a mod already downloaded for the next start shows **Downloaded**, and the header
reads **Downloading mods** while a download runs. **Check** asks Steam now; **Update and restart**
requests a restart that installs what was found, also when automatic installation is off (mod
updates are downloaded first, then the restart is planned). A note under an entry says when an
update is held back because the restart meant to install it did not.

## Backups and logs

Config → Backups and logs:

- **Back up on every planned restart**: takes a world backup while the game is stopped for a
  planned restart.
- **Automatic backups to keep**: counts the backups of planned restarts and those taken before a
  restore or a wipe, clean ones only (see [Backups](backups-and-config-packages.md#world-backups)).
  Manual and uploaded backups stay until deleted.
- **Logs to keep**: logs and crash dumps of this many server starts are kept, per kind of file.

See [Backups and config packages](backups-and-config-packages.md) and
[Logs and monitoring](logs-and-monitoring.md#log-files).

## Accounts

Config → Accounts is for owners only. Each account is checked the way the setup wizard checks it
before it is saved.

- **Steam account**: account name and password. The manager signs in to Steam to check them. The
  account must own DayZ and have Steam Guard off.
- **Steam Web API key**: enables the Workshop search and adds the mods a mod requires. **Remove
  key** turns both off.
- **In-game admin password**: type `#login` and this password in the game chat to get admin
  rights. It is written into `serverDZ.cfg` at the next start. **Remove password** turns `#login`
  off.

Passwords and the key are never shown again after saving; the page only says whether they are
set.

## Other sections

- **Hooks**: [Hooks](hooks.md).
- **Users**: [Users and roles](users-and-roles.md).
- **Files** and **Economy**: [Config files and economy](config-files-and-economy.md).

## Reference: `instance.yaml`

The server settings above are stored in `instance.yaml` in the data volume; the defaults are in
`src/config/defaults.ts`.

| Key | Default | UI |
| --- | --- | --- |
| `name` | `DayZ Server` | Game settings → Server name |
| `maxPlayers` | `60` | Game settings → Max players |
| `password` | empty | Game settings → Join password |
| `autoStart` | `true` | Game settings → Start automatically |
| `launchArgs` | `-adminlog`, `-dologs`, `-freezecheck` | none |
| `keepLogs` | `20` | Backups and logs → Logs to keep |
| `restart.times` | `04:00`, `10:00`, `16:00`, `22:00` | Restarts → Times |
| `restart.warnMinutes` | `15`, `5`, `1` | Restarts → Warnings |
| `restart.message` | `Server restart in {minutes} min: {reason}.` | Restarts → Message |
| `updates.checkMinutes` | `10` | Updates → Check every |
| `updates.game`, `updates.mods` | `true` | Updates → Game updates, Mod updates |
| `updates.restartDelayMinutes` | `5` | Updates → Restart delay |
| `messages.welcome`, `messages.recurring` | empty | Messages |
| `backup.onRestart` | `true` | Backups and logs → Back up on every planned restart |
| `backup.keep` | `14` | Backups and logs → Automatic backups to keep |
