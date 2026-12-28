# Running the server

What happens when the server starts, stops and restarts, how updates and crashes are handled, and
what the Overview and the Console show.

## States

The server state and the controls are in the header of every page. Beyond the obvious ones:

- **Starting** lasts from launch until RCon answers, at most three minutes. Players can join from
  then on. When RCon does not connect, the reason is logged once per run, a wrong password for
  instance.
- **Not responding** replaces Running when the game answered RCon in this run and then has not for
  a minute. It is recorded as an event when it begins and when the game answers again. It only
  reports: the game's own `-freezecheck` and the crash recovery deal with a frozen game, see
  [Crash recovery](#crash-recovery).
- **Unreachable**: the `server` container does not answer, see
  [Architecture](architecture.md#two-containers).
- **Updating, Starting, Stopping, Busy** show what runs as a second line, and a thin bar along the
  lower edge of the header. During a download the line names the step: the game with its
  percentage, then each mod by its place and name ("Mod 4 of 14: …"). The bar fills only as far
  as that is known: Steam reports a percentage for the game but none for a single mod, so mods
  count one by one. The Server card on the Overview shows the same in full, with the sizes.
- **Restart needed** (a badge next to the controls): settings were saved that the game reads only
  at start.

## What a start does

Every start, whether from Start, a planned restart or crash recovery, runs these steps:

1. Delete old logs and dumps, before anything else, so a volume that logs have filled up gets room
   again, see [Log files](#log-files).
2. Install or update the server and the mods through SteamCMD, as the [update](#updates) settings
   say. A missing server and missing mods are always downloaded; the server counts as installed
   once Steam's manifest names its build. During a game update the mission
   folder is set aside, see [Config files](mods-and-config.md#config-files). The very first
   install only happens on a start someone asks for (**Install and start**): on its own, the
   manager starts an installed server only.
3. Mirror each mod into the server folder as `@<folder name>` with every path in lowercase (the
   Linux server cannot resolve mixed-case mod files); a mod whose folder already holds its
   download is left as it is. Copy each mod's `.bikey` files to `keys/`, remove `@` folders of mods
   no longer in the list, and remove keys that only those mods or a mod's version before brought.
4. Run the [config check](mods-and-config.md#config-check) and log its result. It never stops the
   start.
5. Write `serverDZ.cfg` and `beserver_x64.cfg` (lowercase, as Linux needs), then launch the game
   through the runner.

So every change to settings, mods or config files takes effect with the next start.

## Stopping

A stop saves the world first; a hard kill while the game saves can corrupt it. RCon `#shutdown` and
SIGTERM both make the game save and exit, usually within about 12 seconds. So the manager:

1. asks through RCon (or sends SIGTERM at once when RCon is not connected),
2. sends SIGTERM as a second clean request if the game still runs a minute later,
3. sends SIGKILL only when it still runs 10 minutes after the stop began, recorded as `killed`.

A large world can take minutes to save, so **Stopping** can last a while. A stop that fails while
the game still runs leaves the game running and supervised; once a clean request has reached the
game, its exit counts as the stop, not as a crash.

**Start** on a running server and **Stop** on a stopped one are refused (`409`) and change nothing.

A manager restart while a stop is waiting for the game to save is the one case where a stop is
lost: the new manager takes the still running game over as wanted, so its exit counts as a crash
and the game is started again. Stop it once more after the manager is back.

The last end of the game decides whether the next backup is marked unclean: an exit code is clean,
a signal is not, and so is a run the server container lost with itself (its restart took the game
along without an exit to report).

## Planned restarts

One coordinator owns every planned restart, so restarts never overlap or loop:

- **One plan at most.** Fixed times, update restarts and manual restarts (Overview → Next restart,
  or "Restart in 5 minutes" under the Restart button) merge into one plan. "Restart now" under the
  same button restarts at once and drops whatever is planned. A fixed time within 30 minutes after an update or manual restart joins it at
  the earlier time, and the warnings name every reason.
- **Fixed times** are local times of the server (`TZ`). A time is skipped when the server started
  less than 30 minutes before it.
- **Warnings** go out through RCon at the configured minutes before the restart, one message each,
  with the [placeholders](players.md#in-game-messages) of in-game messages plus `{minutes}` and
  `{reason}`. An empty server is restarted right away for an update or a manual restart; fixed
  times keep their time.
- **No loops.** An update still reported after the restart meant to install it is not planned
  again until Steam reports a newer version or it is applied by hand; the Updates card notes this.
  Cancelling a plan skips its updates the same way, and its fixed time.
- **Start, Stop, Restart** and every operation that stops the game (backup, restore, wipe, config
  package import) act at once and drop the plan; only one of them runs at a time. A mod download
  ahead of a planned restart (see below) is ended for them, so that they begin at once instead of
  waiting for SteamCMD. A request that is refused changes nothing: one that cannot work (a restore
  of a backup without the chosen parts, an import with nothing staged) or that arrives while
  another operation runs leaves the plan and the download as they were. While the server is
  stopped, nothing is planned.
- **Backups**: a planned restart takes a world backup while the game is stopped, when **Back up on
  every planned restart** is on. The Restart button takes none. A failed backup does not keep the
  server down; it is recorded as `backup-failed`.
- **One way down and up again.** A restart and every operation that needs the game stopped go
  through the same steps: stop the game cleanly, do the work (for a planned restart its backup, if
  any), start the game. They differ only in the work and in one rule: a restart starts the game
  also when it was down, the others only when it ran.

A restart planned with a countdown is carried out by the coordinator; planning and cancelling it
are recorded with the user, the restart itself names nobody.

## Updates

The manager asks Steam for the latest server build and mod versions every **Check every** minutes
(at least 2). **Check** on the Updates card starts a check at once; the card shows **Checking …**
until it is done, which can take a while when SteamCMD is busy with a download.

- With **Game updates** or **Mod updates** on, such updates are installed on every start, and a
  new release found by the check plans a restart after **Restart delay**. With them off, updates
  are only reported. **Update and restart** on the Overview works either way.
- **Mod updates are downloaded ahead**, while the game runs: SteamCMD puts changed files next to
  the ones the game has loaded. The restart is planned only once the download is done or has
  failed, and the delay counts from then, so the downtime stays short. Updates found while a
  download runs are downloaded as well before the restart is planned, and any other restart that
  falls due meanwhile waits for the download. A failed download is tried again during the
  restart, which reports the failure. A download ended for a manual operation, or because the
  game went down (a crash, so that the start after it does not wait for SteamCMD), is no failure
  and plans nothing. With **Mod updates** on, the start that operation leads to downloads what is
  left, with the game down; if it starts nothing, the next check finds the update again. With
  them off, the update stays available and the item stays as the download left it, which can be
  half replaced, until **Update and restart** finishes it.
- **Game updates are not downloaded ahead**, since SteamCMD updates the server folder in place. A
  check that finds both plans one restart once the mods are downloaded.
- A mod update counts as available until a start has loaded it. A downloaded mod is told from its
  files: SteamCMD puts a new file in the place of a changed one, so the mod's `@` folder in the
  server folder, which the last start mirrored, no longer holds the files of the download. This
  needs no clock and holds across a manager restart; such a mod plans its restart at the next
  check without downloading again. A cancelled restart skips its updates until a newer version; a
  downloaded mod simply loads with the next start.
- A newly added mod plans no restart and is not downloaded ahead; it is downloaded at the next
  start. The `updated` event for mods is recorded once, by the start that mirrors them, also when
  that start fails afterwards and is tried again: **Mods installed** for mods the server folder
  did not have, **Mods updated** for another version of ones it had.
- A server that is not installed has no game update: the installation is the first start
  (**Install and start**), and the Updates card says **Not installed** until then.
- What the manager remembers about failed and skipped updates is kept in memory only; after a
  manager restart the same update may be tried once more.

## Crash recovery

While the server is wanted (started and not stopped on purpose), the manager keeps it running:

- A crash is restarted after 10 seconds. A mod download ahead of a planned restart is ended
  first, so the start does not wait for it; it downloads what is left itself.
- A start nobody waits for that fails (on boot, after a crash, or when a restart or another
  operation starts the game again) is retried after 10 s, 20 s, 40 s and so on, up to 5 minutes,
  and recorded as `start-failed`.
- A start by hand that fails is not retried and does not make the server wanted: it stays stopped,
  and no later backup or import starts or installs it.
- Crashes and failed starts count together: after five within ten minutes the manager stops trying
  and says so in one last event.
- A frozen game is only restarted with **Restarts → Frozen server → Restart a frozen server**
  (launch argument `-freezecheck`, on by default): the game then ends itself when it freezes, which
  counts as a crash. Without it a frozen server stays frozen and only shows as Not responding.

## Crash reports

When the game exits unexpectedly, the manager writes a Markdown crash report to `crashes/`, the
newest 10 kept. It collects facts without interpreting them: time, uptime, exit code or signal,
game build, mission, mods with Workshop IDs, the last 300 lines of that run's `.RPT`, its crash log
if the game wrote one, and the names of dump files written during the run. The `crashed` event in
the Activity card offers the report while it is kept. The manager does not analyse game logs,
with two exceptions, see [Game logs](architecture.md#game-logs).

## Logging

**Backups & logs** switches what the game logs, under **Admin log** and **Server log**. Like every
launch option it takes effect at the next start (the server shows Restart needed).

- **Write the admin log** (launch argument `-adminlog`, on by default): the `.ADM` file with
  connections, hits and kills; the [kill feed](hooks.md#kill-feed) and the [chat](players.md#chat)
  need it. Its details are
  `serverDZ.cfg` entries, written as `1` when on and left out when off: **Player hits only**
  (`adminLogPlayerHitsOnly`, no hits on infected and animals), **Placed items**
  (`adminLogPlacement`), **Base building** (`adminLogBuildActions`: build, dismantle, destroy),
  **Player list every 5 minutes** (`adminLogPlayerList`, with positions).
- **Write the detailed server log** (`-dologs`, on by default): the `.RPT` file that
  [crash reports](#crash-reports) quote. **Average FPS every**, **Memory every** and **Player count
  every** write that statistic into it every so many seconds (`logAverageFps`, `logMemory`,
  `logPlayers`, 1 to 3600); empty leaves the entry out, which is off.

The detail switches are disabled while their log is off. The `serverDZ.cfg` entries belong to the
content and also show in Game settings → serverDZ.cfg. Debug logs of the economy are switched in
the mission's `cfgeconomycore.xml`; the [config check](mods-and-config.md#config-check) warns while
one is on.

## Activity and performance

The **Activity** card lists the [event history](architecture.md#events) by day, each event tagged
with its group in the colour of its severity (the same as in Discord, see the
[event list](reference.md#events)) and with the user who caused it (see
[Audit](users-and-roles.md#audit)); it can be filtered by group. Its header shows the result of the
[config check](mods-and-config.md#config-check).

The **Performance** card shows players, CPU and memory over 1 hour, 24 hours or 7 days, and the
disk use of the data volume.

- CPU is percent of one core, so it exceeds 100 % with several cores busy.
- The memory scale is the `server` container's memory limit, else the machine's memory.
- Gaps mean the server was stopped or the manager was down. The player line also has a gap while
  the player count is unknown: before RCon has connected and while it is down.
- One sample a minute, seven days kept. Longer ranges are averaged
  into fewer than 300 points, players at their highest.
- At 90 % disk use the disk shows **Almost full** and a `disk-low` event is recorded, once, and
  again only after the space has recovered.

## Console

**Live** shows the manager's log and the game's output. The last 1500 lines of each source are kept
in memory; after a manager restart the game's recent output is replayed with its original times.
The values of the accounts, `UI_PASSWORD`, the RCon password and the runner token are replaced with
`***` wherever they appear. Admins can send RCon commands below the log.

### Log files

**Log files** shows one log at a time. The first dropdown picks the kind (`.RPT`, `.ADM`,
`script_*.log` and `crash_*.log` in `profiles/`, `error_*.log` in the server folder) and opens its
newest file; the second goes back to earlier files of that kind, those of the running server marked
"(current)". The newest server log opens first. The viewer opens a file at its end and loads up to 20,000 lines; the rest is in the download.
Search returns the first 500 matching lines, ignoring case.

The game and mods write new logs and dumps on every start (`.RPT`, `.ADM`, `.log`, `.mdmp` in
`profiles/` and below, `error_*.log` in the server folder). First thing on each start the manager
deletes older ones: of every kind of file (the same name with other numbers) the newest **Logs to
keep** stay, by modification time. Mods' own logs are pruned the same way but not listed.
