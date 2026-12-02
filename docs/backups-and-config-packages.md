# Backups and config packages

The manager keeps two kinds of archives. **World backups** on the Backups page hold the state of
the world: map, characters, mod data and access lists. **Config packages** on the Export / Import
page hold the configuration, to carry a tested setup from one instance to another and to go back
to an earlier one. This page covers both, and the wipe.

## World backups

The Backups page lists every backup with its time, reason, mission, game build and size.

- **Create backup** takes a backup now, as one operation like a restore: a running game is stopped
  cleanly (after a confirmation), the backup is taken, and the game starts again. While the game is
  stopped the backup is simply taken. It is recorded in the history like a restart backup. A
  backup changes nothing on the server, so the game starts again also when the backup fails; the
  failure is still reported.
- **Back up on every planned restart** (Config → Backups and logs) takes one while the game is
  stopped for a planned restart.
- **Download** saves a backup as one `.tar.gz` file; **Upload** adds such a file, for instance
  from another instance.
- **Delete** removes a backup.

Reasons shown in the list: Restart, Manual, Before restore, Before wipe and Upload.

A backup is always taken after the game has ended. When it last ended by a signal rather than on
its own (killed at the end of a stop that took too long, or a crash), the world on disk may be
half-written: the backup is still taken, since it may be the only copy, but it is marked **Unclean
stop** in the list, the restore dialog and the history. The manager judges this from the process
exit only, never from game logs.

**Automatic backups to keep** (Config → Backups and logs) counts only the automatic ones: Restart,
Before restore and Before wipe, and of those only the clean ones. The newest clean ones are kept,
together with any unclean ones newer than the oldest of them; older automatic backups are deleted.
So an unclean backup never pushes out a good one. Manual and uploaded backups stay until deleted.

Backups and config packages are written under a temporary name and get their final name only when
complete. A write the manager did not finish is never listed or offered for download, and is
removed with the next start.

### Restore

**Restore** asks which parts of the backup to restore:

- **World and players**: replaces the current mission's `storage_*` folders. It is refused when
  the backup is from another map (the part of the mission name after the last dot); another
  mission folder on the same map is fine.
- **Mod data**: replaces each top-level entry of the backup's `profiles/` as a whole and leaves
  the other entries alone.
- **Bans and whitelist**: overwrites `ban.txt`, `whitelist.txt`, `priority.txt` and
  `battleye/bans.txt` with the backup's versions.

A restore is one operation: a running game is stopped cleanly, the current state is saved as a
"Before restore" backup, the parts are restored, and the game starts again if it was running and
the restore succeeded. After a failure the safety backup holds the previous state.

### Upload

An uploaded archive is streamed to disk and every entry is checked before anything is unpacked:
only the layout below, no absolute paths, no `..`, no links or special files, within size limits
(8 GB uploaded, 32 GB unpacked). It is then listed with the reason Upload, its other details kept.
An archive without a valid `backup.json` is listed as invalid and can only be deleted.

## Wipe

The **Wipe** card on the Backups page deletes world state of the current mission:

| Wipe | Deletes |
| --- | --- |
| Players | Characters and what they carry (`players.db`). The world stays. |
| World | Loot, bases, vehicles and the mods' world data: everything in `storage_*` but `players.db`. Characters stay. |
| Everything | The whole `storage_*` folders, characters included. |

A wipe runs like a restore: a running game is stopped, the current state is saved as a "Before
wipe" backup, the files are deleted, and the game starts again if it was running. If that backup
fails, nothing is deleted.

A wipe does not touch `profiles/`. Mods keep their own data there, for example bank balances;
check per mod what should be cleared and do that by hand.

## Config packages

A config package carries the whole configuration: the mission, the mod lists, the
`serverDZ.cfg` entries, and a snapshot of the mission folder and the `profiles/` config files as
they are on the server, without runtime data (`storage_*`, logs and dumps). It does not carry
instance settings, accounts, users or hooks.

The Export / Import page has two cards:

- **Config package**: **Export** creates a package and downloads it. **Import** uploads a package
  and shows a preview of what applying it would change.
- **History**: the packages on this instance, newest first, with label, origin, mission, mods and
  size. **Create snapshot** saves the current configuration. **Preview** stages a package from the
  history, **Download** saves it, **Delete** removes it. The automatic `before-import` snapshots
  are marked Automatic, and only the newest 30 of them are kept. Packages a person made (snapshots
  and exports) stay until deleted.

The typical flow: export on a test instance, import on production.

### Preview

The preview shows where the package comes from and when it was made, and everything applying it
would change: the mission, added and removed mods and a changed load order, each `serverDZ.cfg`
entry with its current and new value, the mission files added, changed and removed, and the
`profiles/` files added and changed. **Compare** shows a changed text file side by side. A package
made with a different game build is pointed out. **Discard** drops the staged package.

`profiles/` mixes configuration with data that belongs to the instance, such as player files,
admin lists and mod databases. Of its files only the checked ones are taken over, by default the
added ones; files the package does not contain are never removed. Mission files and settings are
always applied as a whole: afterwards the package's mission folder on the server holds exactly the
package's files, and files the package does not contain are deleted. Runtime data stays untouched.

### Apply

**Apply** (**Apply and restart** while the server runs) is one operation: a running game is
stopped cleanly, the current configuration is saved to the history as `before-import`, the
package is applied, and the game starts again if it was running.

When the mission changes to another folder on the same map, **Keep the current world** moves the
`storage_*` folders to the new mission folder if it has none yet. On another map the world stays
where it is.

Uploads are checked entry by entry like backups (512 MB uploaded, 2 GB unpacked). Keys of
`content.yaml` this version does not know are ignored, so packages of older and newer versions
stay importable.

## Reference: archive layouts

A world backup is one `.tar.gz`, independent of the mission folder's name:

```text
backup.json          manifest, first entry: format, createdAt, reason, cleanStop, instance,
                     mission, gameBuild, mods, parts. Without cleanStop (older backups) it
                     counts as clean.
world/storage_<n>/…  every storage_* folder of the current mission: world, players, mod data
profiles/…           mod data and config, without logs and dumps
access/…             ban.txt, whitelist.txt, priority.txt, battleye/bans.txt, those that exist
```

Backup reasons in `backup.json`: `restart`, `manual`, `before-restore`, `before-wipe`, `upload`.

A config package:

```text
manifest.json   first entry: format, createdAt, label, automatic, instance, managerVersion,
                gameBuild, mission, mods. Missing in packages of older versions, whose origin is
                unknown. Without `automatic` a package counts as made by a person.
content.yaml    mission, mods, server mods, serverDZ.cfg entries
files/…         laid out like the server folder: a snapshot of the mission folder and the
                profiles/ config files as they are on the server, without runtime data
```

## Reference: API

Backups, wipes and packages need the data permission, see
[Users and roles](users-and-roles.md).

| Route | Purpose |
| --- | --- |
| `GET /api/backups` | List backups. |
| `POST /api/backups` | Create a manual backup. Answers `202`; the outcome shows in the status. |
| `POST /api/backups/upload` | Upload a backup, raw `application/gzip` body. |
| `GET /api/backups/<name>/download` | Download a backup. |
| `POST /api/backups/<name>/restore` | `{ parts }`, any of `world`, `profiles`, `access`. Answers `202`; the outcome shows in the status. |
| `DELETE /api/backups/<name>` | Delete a backup. |
| `POST /api/world/wipe` | `{ scope }`: `players`, `world` or `all`. Answers `202`. |
| `GET /api/packages` | The history. |
| `POST /api/packages` | `{ label? }`: create a package. |
| `GET /api/packages/<name>/download` | Download a package. |
| `DELETE /api/packages/<name>` | Delete a package. |
| `POST /api/packages/<name>/stage` | Stage a package from the history. |
| `POST /api/packages/staged` | Stage an uploaded package, raw `application/gzip` body. |
| `GET /api/packages/staged` | `{ preview }` of the staged package, `null` when none. |
| `GET /api/packages/staged/compare?path=` | Current and staged version of a changed file. |
| `POST /api/packages/staged/apply` | `{ profiles, keepWorld }`. Answers `202`. |
| `DELETE /api/packages/staged` | Discard the staged package. |
