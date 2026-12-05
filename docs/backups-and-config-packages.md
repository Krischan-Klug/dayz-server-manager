# Backups and config packages

Two kinds of archives: **world backups** hold the state of the world (map, characters, mod data,
access lists); **config packages** hold the configuration, to carry a tested setup to another
instance or go back to an earlier one. Their file layouts are in the
[reference](reference.md#archive-layouts).

## One operation while stopped

Creating a backup, restoring, wiping and importing a config package each run as one operation: a
running game is [stopped cleanly](server.md#stopping), the work is done, and the game starts again
if it was running, or about to be started again after a crash. Restore, wipe and import first save
the current state ("Before restore", "Before wipe" backups, a `before-import` package), so a failure
leaves a way back. A failure before anything on the server changed (the check, that safety backup,
or any manual backup) starts the game again; one after the changes began leaves it stopped for
someone to look. Every failure is recorded: `backup-failed` for a manual backup or one before a
planned restart, `operation-failed` for a restore, wipe or import.

A request is checked before any of this begins, and one that cannot work is refused at once with
the reason, while nothing has changed: a restore of a backup that is invalid, lacks a chosen part
or holds the world of another map, an import with nothing staged or with a file the package does
not offer, and any of them while another operation runs. Only a request that is accepted drops a
[planned restart](server.md#planned-restarts) and ends a mod download ahead of it. While an
operation runs, archives are also neither deleted (it may be the one it uses) nor config packages
created (during a game update the mission folder is set aside).

Each new archive is checked like an upload before it gets its name, so one that could not be
restored fails at once, loudly. Archives never contain links or native code (`.so`, `.dll`, `.exe`
and other executables and scripts): the manager leaves them out, and an upload or import with one is
refused.

## World backups

A backup is always taken after the game has ended. When it last ended by a signal rather than on
its own (killed at the end of a stop, or a crash), the world on disk may be half-written: the
backup is still taken, since it may be the only copy, but it is marked **Unclean stop** in the
list, the restore dialog and the history. This is judged from the process exit alone.

**Automatic backups to keep** counts only automatic backups (Restart, Before restore, Before wipe)
and of those only clean ones. The newest clean ones stay, plus any unclean ones newer than the
oldest of them; older automatic backups are deleted. So an unclean backup never pushes out a good
one. Manual and uploaded backups stay until deleted.

### Restore

A restore can take any of three parts:

- **World and players**: replaces the current mission's `storage_*` folders. Refused when the
  backup is from another map (the part of the mission name after the last dot); another mission
  folder on the same map is fine.
- **Mod data**: replaces each top-level entry of the backup's `profiles/` as a whole and leaves the
  other entries alone.
- **Bans and whitelist**: overwrites `ban.txt`, `whitelist.txt`, `priority.txt` and
  `battleye/bans.txt`.

What a restore replaces is moved aside first and deleted only once everything is in place; if
anything fails halfway, it is put back.

### Upload

An uploaded archive is streamed to disk and every entry is checked before anything is unpacked:
only the documented layout, no absolute paths, no `..`, no links or special files, at most 8 GB
uploaded and 32 GB unpacked. It is listed with the reason Upload. An archive without a valid
`backup.json` is listed as invalid and can only be deleted.

## Wipe

| Wipe | Deletes in the current mission |
| --- | --- |
| Players | Characters and what they carry (`players.db`). The world stays. |
| World | Loot, bases, vehicles and the mods' world data: all of `storage_*` but `players.db`. |
| Everything | The whole `storage_*` folders. |

A wipe never touches `profiles/`. Mods keep data there, for example bank balances; clear that by
hand per mod where needed.

## Config packages

A config package carries the mission name, the mod lists, the `serverDZ.cfg` entries, and a
copy of the mission folder and of `profiles/` as they are on the server. Everything a mod keeps in
`profiles/` is part of it, settings and the mod's own data alike (bank accounts, admin rights):
which is which is the admin's to know. Left out is only what the game itself writes: the world
(`storage_*`), logs and dumps, its cache (`profiles/DataCache/`) and its own profile
(`profiles/users/`). Its `content.yaml` is the content the manager runs with,
written as a save writes it, not a copy of the file with its comments. It does not carry
instance settings, accounts, users or hooks. The typical flow: export on a test instance, import on production. A new instance can
import before its server is installed: the first install then downloads the package's mods and
keeps its mission.

The package list (Config → Export / Import → Packages) holds the packages created there (Create
package), the exports and the automatic `before-import` packages. Of the `before-import` packages the newest 30 are
kept; the others stay until deleted.

### Import

A package is imported in two steps. Staging it, by Upload or by Preview in the package list, shows
everything importing it would change, including a different game build. Import then takes it over:

- **The content is taken over as a whole**: the mission name, the mod lists and the `serverDZ.cfg`
  entries.
- **Every changed file is listed and checked**: in the mission folder the files the package adds,
  changes and, because it does not have them, removes; in `profiles/` the files it adds and
  changes. Nothing in `profiles/` is ever removed. With every file checked, the mission folder
  afterwards holds exactly the package's files; removed files go only after all others are in
  place.
- **An unchecked file stays as it is on this server.** That is the way to keep, for example, the
  bank accounts of a live server when the package comes from a test instance that has its own.
  The manager does not know which side changed a file: what is checked is replaced.
- The list is grouped by where a file comes from: **DayZ** for the game's own mission files (the
  names its stock missions have, such as `db/` and `init.c`), then one group per folder that mods
  or you added (`expansion/`, `mods/<mod>/`), and in `profiles/` one group per folder, which is a
  mod's. A checkbox on a group stands for all of its files.
- Runtime data stays untouched. When the mission changes to another folder on the same map,
  **Keep the current world** moves the `storage_*` folders along if the new folder has none yet.
- Uploads are checked like backups (512 MB uploaded, 2 GB unpacked). Unknown keys in
  `content.yaml` are ignored, so packages of older and newer versions stay importable; what a save
  would refuse (a mod twice, an entry the manager writes, a line break in a value) is refused.
- The content replaces the current one like a save does, whatever a Config page has open: that
  page is told on its next save that the content was changed elsewhere. The file is written the
  way every save writes it, with the keys this version knows.
- An import also works while `content.yaml` is
  [invalid on disk](mods-and-config.md#game-settings), and repairs it: the preview compares with
  the last valid version, the one the manager goes on with, and that version is what the
  `before-import` package holds.
- While an import runs, the staged package cannot be replaced or discarded (`409`), so what is
  imported is what the preview showed.
