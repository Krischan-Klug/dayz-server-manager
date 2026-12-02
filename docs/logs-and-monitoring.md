# Logs and monitoring

How to see what the server is doing: the Overview with its status, performance, events and crash
reports, the Console with the live log and the game's log files, how the manager keeps a crashed
server running, and how it keeps logs from filling the disk.

## Overview

The Overview is the start page. Its cards:

- **Server**: state, uptime, players and mission.
- **Next restart** and **Updates**: see [Configuration](configuration.md#restarts).
- **Performance**: players, CPU, memory and disk, see [below](#performance).
- **Activity**: the events with their crash reports, and the config check, see [below](#activity).

The server status and, for admins and owners, the controls (Start, or Restart and Stop) are in
the header on every page. The state reads
Running, Starting, Updating, Stopping, Stopped, Not installed or Failed; **Unreachable** means the
`server` container does not answer, **Manager unreachable** that the browser lost the manager.
**Not responding** (amber, with the time it began) replaces Running when the game, after it had
answered RCon in this run, has not answered for a minute; it is recorded as an event when it
begins and when the game answers again, see [Architecture](architecture.md#what-a-start-does).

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
24 hours or 7 days, and the disk space used on the data volume ("41 GB of 1007 GB").

- CPU is in percent of one core, so it goes above 100 % with several cores busy.
- The memory scale is the `server` container's memory limit, else the machine's memory.
- Gaps mean the server was stopped or the manager was down.

The manager samples once a minute into `metrics.jsonl`, keeps seven days and compacts the file
once a day. The longer ranges are averaged into fewer than 300 points, players at their highest.

When 90 % or more of the data volume is used, the disk is shown in the warning colour with an
**Almost full** badge, and a "Low disk space" event is recorded once, and again only after the
space has recovered.

## Activity

The **Activity** card lists the events of the server, newest first, each with the user who caused
it ("· by name"). About eight fit; the list scrolls, and **Show more** loads earlier ones into it.
The newest 2000 events are kept, a busy week of config changes and more. What is recorded is listed under
[Architecture](architecture.md#events); the same events can be sent elsewhere with
[hooks](hooks.md).

A `crashed` event carries its [crash report](#crash-reports) for admins and owners, while the
report is kept.

The [config check](config-files-and-economy.md#config-check) is the status in the card's header:
**Config OK**, or the number of problems, in the colour of the worst. Clicking the number shows
the findings above the events; they open by themselves when one is an error.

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

The report belongs to the `crashed` event of that exit, which stores its file name. In the
[Activity](#activity) card that event offers **Copy report**, which copies it as text, and
**Download**, which saves it; for admins and owners only. Events from before this link, and those
whose report has been pruned, show no actions.

## Reference: API

| Route | Permission | Purpose |
| --- | --- | --- |
| `GET /api/status` | view | Server state, players, plan and updates. |
| `GET /api/events?limit=` | view | The history, newest first, at most 2000; a crash with the file name of its report while it is kept. |
| `GET /api/metrics?range=1h\|24h\|7d` | view | Performance samples. |
| `GET /api/logs/live` | view | Manager log and game output as Server-Sent Events: the retained lines first, then live. |
| `GET /api/logs` | view | The log files. |
| `GET /api/logs/<name>?before=<byte offset>&limit=<bytes>` | view | Whole lines ending at `before`, 256 KB by default, at most 1 MB. |
| `GET /api/logs/<name>/search?q=` | view | Search a file. |
| `GET /api/logs/<name>/download` | view | Download a file. |
| `POST /api/rcon` | server | `{ command }`, answers `{ response }`. |
| `GET /api/crashes/<name>` | data | One report as Markdown. |
| `GET /api/crashes/<name>/download` | data | Download a report. |

A log file is named by its file name alone and accepted only while it is in the listing; links
are never followed.
