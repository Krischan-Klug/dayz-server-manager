# Logs and monitoring

How to see what the server is doing: the Overview with its status, performance, history and crash
reports, the Console with the live log and the game's log files, how the manager keeps a crashed
server running, and how it keeps logs from filling the disk.

## Overview

The Overview is the start page. Its cards:

- **Server**: state, uptime, players and mission.
- **Next restart** and **Updates**: see [Configuration](configuration.md#restarts).
- **Performance**: players, CPU, memory and disk, see [below](#performance).
- **Players**: who is online, and a message to everyone in game.
- **Config check**: see [Config files and economy](config-files-and-economy.md#config-check).
- **History**: the event history, see [below](#history).
- **Crashes**: crash reports, for admins and owners, see [below](#crash-reports).

The server status and, for admins and owners, the controls (Start, or Restart and Stop) are in
the header on every page. The state reads
Running, Starting, Updating, Stopping, Stopped, Not installed or Failed; **Unreachable** means the
`server` container does not answer, **Manager unreachable** that the browser lost the manager.

## Console

### Live

Console → Live shows the manager's log and the game's output as they happen, with switches for
the sources Manager, Steam and Server. The last 1500 lines of each source are kept in memory;
after a manager restart the game's recent output is replayed with the times it was written.
The values of the accounts, `UI_PASSWORD`, the RCon password and the runner token are replaced
with `***` wherever they would appear in the log.

Admins and owners can send an **RCon command** below the log, for example `players`; the answer
is shown under the field.

### Log files

Console → Log files lists the game's own logs, newest first, those of the running server marked:
server logs (`.RPT`), admin logs (`.ADM`), `script_*.log` and `crash_*.log` in `profiles/`, and
the `error_*.log` files in the server folder. Mods' own logs and dumps are pruned like the others
but not listed.

A file opens at its end; **Load earlier** loads earlier parts, up to 20,000 lines in the viewer.
The rest is in the download. **Search this file** finds the first 500 matching lines, ignoring
case. Bytes that are not UTF-8 show as `�`.

The game and mods write new logs and dumps on every start: `.RPT`, `.ADM`, `.log` and `.mdmp` in
`profiles/` and its subfolders, and an `error_*.log` in the server folder. First thing on each
start, before downloads and config, the manager deletes the older ones, so a volume that logs
have filled up recovers: of every kind of file (the same name with other numbers), the newest
**Logs to keep** (Config → Backups and logs, default 20) stay, by modification time.

Container logs are separate: Docker rotates them at five files of 10 MB per container, see
[Architecture](architecture.md#two-containers).

## Performance

The **Performance** card shows players, the game's CPU load and its memory over the last hour,
24 hours or 7 days, and the disk space used on the data volume.

- CPU is in percent of one core, so it goes above 100 % with several cores busy.
- The memory scale is the `server` container's memory limit, else the machine's memory.
- Gaps mean the server was stopped or the manager was down.

The manager samples once a minute into `metrics.jsonl`, keeps seven days and compacts the file
once a day. The longer ranges are averaged into fewer than 300 points, players at their highest.

When free space falls below 10 % or 5 GB, whichever is smaller, a "Low disk space" event is
recorded once, and again only after the space has recovered.

## History

The **History** card lists the events of the server, newest first, each with the user who caused
it ("· by name"). The newest 500 events are kept. What is recorded is listed under
[Architecture](architecture.md#events); the same events can be sent elsewhere with
[hooks](hooks.md).

## Crash recovery

While the server is wanted (started and not stopped on purpose), the manager keeps it running:

- A crash is restarted after 10 seconds.
- A start nobody waits for that fails, on boot, after a crash or after a restart, is retried with
  a growing pause (10 s, 20 s, 40 s, up to 5 minutes) and recorded as "Start failed".
- Crashes and failed starts count together: after five within ten minutes the manager stops
  trying and says so in one last event.
- A stop that fails while the game still runs leaves everything as it was: the game stays
  supervised and wanted.

## Crash reports

When the game exits unexpectedly, the manager writes a crash report: one Markdown file in
`crashes/`, the newest 10 kept. It collects what is known, without interpreting it: time, uptime,
exit code or signal, game build, mission, the mods with their Workshop IDs, the last 300 lines of
that run's server log (`profiles/*.RPT`), that run's crash log if the game wrote one, and the
names of the dump files written during the run.

The **Crashes** card lists them; **Copy report** copies one as text, **Download** saves it.

## Reference: API

| Route | Permission | Purpose |
| --- | --- | --- |
| `GET /api/status` | view | Server state, players, plan and updates. |
| `GET /api/events?limit=` | view | The history, newest first, at most 500. |
| `GET /api/metrics?range=1h\|24h\|7d` | view | Performance samples. |
| `GET /api/logs/live` | view | Manager log and game output as Server-Sent Events: the retained lines first, then live. |
| `GET /api/logs` | view | The log files. |
| `GET /api/logs/<name>?before=<byte offset>&limit=<bytes>` | view | Whole lines ending at `before`, 256 KB by default, at most 1 MB. |
| `GET /api/logs/<name>/search?q=` | view | Search a file. |
| `GET /api/logs/<name>/download` | view | Download a file. |
| `POST /api/rcon` | server | `{ command }`, answers `{ response }`. |
| `GET /api/crashes` | data | The crash reports. |
| `GET /api/crashes/<name>` | data | One report as Markdown. |
| `GET /api/crashes/<name>/download` | data | Download a report. |

A log file is named by its file name alone and accepted only while it is in the listing; links
are never followed.
