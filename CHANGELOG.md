# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/): from 1.0.0 on, the stored files (`instance.yaml`,
`content.yaml`, the JSON files in `/secrets`, `players.json`, the history and the archive
formats) and the HTTP API only change in ways that older data keeps working with, unless a major
version says otherwise.

## [1.0.0] - Unreleased

The first release. Everything before it was pre-release development (0.1.0).

### Added

- Server: installs and updates the DayZ Linux server and Workshop mods through SteamCMD; mod
  updates download while the game runs. Planned restarts (fixed times, game and mod updates,
  manual) merged into one plan with in-game warnings. Clean stops that let the world save, crash
  recovery and copyable crash reports.
- Mods and config: Workshop mods in load order, collections, Workshop search and required mods;
  an editor for the mission and `profiles/` files that never overwrites a change made elsewhere;
  economy files per mod with a preview of every file, also those to merge by hand, before it is
  added; missing vanilla items; a read-only config check.
- Mod modules: features for particular mods, shown only while the mod is in the mod list and tagged
  with its title: Expansion's chat settings, Community Online Tools' admins and roles, and the
  settings of BaseBuildingPlus. A save changes only the values it names in the mod's own file and
  restarts a running server.
- Players: online list, chat from the admin log, known players, kick, ban (BattlEye), whitelist and
  priority queue; welcome, recurring and direct in-game messages. Every action that stops the
  server names the players online first.
- Data: world backups and restores by part, with uploads and downloads; wipes; config packages to
  move a tested setup from a test to a live instance, with a diff preview. Failed backups,
  restores, wipes and imports are events (`backup-failed`, `operation-failed`) that hooks can send.
- Monitoring: status, live log, log file viewer, CPU, memory, player and disk charts; an event
  history and hooks to Discord or any webhook, with a kill feed and a live status message.
- Access: users with the roles moderator, admin and owner; every change is attributed in the
  history. The UI shows the manager's version.
- Loot editor: Config → Loot edits the loot types of `db/types.xml` and the registered types files
  in a table, with the limits definitions as choices; a save touches only the edited types.

### Security

- Without `UI_PASSWORD`, the first-run setup needs a setup code that the manager prints to its log.
- `UI_PASSWORD` must be at least 10 characters.
- SteamCMD and its saved Steam login live in a volume only the manager mounts (`/steam`), so the
  game process can no longer replace a program the manager runs.
- Passwords are hashed with stronger scrypt parameters, which each hash records.
- Each user has a random session id: a user created under the name of a removed one never takes
  over its sessions.
- Login limits count per client address and name; reaching the overall limit is logged.
- Hooks to this machine or private networks are refused unless `ALLOW_PRIVATE_HOOKS=true`; webhook
  signatures include a timestamp (`X-Signature-Timestamp`).
- Both containers run without Linux capabilities and with `no-new-privileges`.
- Every stored file is flushed to disk before it replaces the old one; a file in `/secrets` that
  cannot be read stops the manager instead of being replaced.

### Upgrading

From a 0.1.0 installation (pre-release); a new installation needs none of this.

- **Users**: the password hashes and `users.json` changed. Remove `/secrets/users.json` and sign
  in with `UI_PASSWORD` (set one first if there is none), then add the users again.
- **Hooks**: `hooks.json` is now `{ "version": 1, "hooks": [...] }`. Wrap the old list in that
  object, or remove the file and add the hooks again. Webhook receivers that check the signature
  must use the new scheme, see `docs/hooks.md`.
- **SteamCMD** moves to the new `steam` volume and installs itself there on first use (about a
  minute). The old copy stays in the data volume, with the saved Steam login in it, where the game
  can read it: rename `/data/steamcmd/` to something else, restart the game, and once it starts and
  players can join, delete it together with SteamCMD's own files in the game's home folder
  (`/data/home/Steam/`, `/data/home/.steam/`).
- **`players.json`** in the old format is moved aside as `players.json.unreadable` on the first
  start; the list of known players begins anew.
- **`content.yaml`** holding something a save would refuse, edited in by hand or written by an
  early pre-release (a mod twice, two mods with one folder name, a `serverDZ.cfg` entry the
  manager writes or one set twice in different case, a line break in a value) is no longer
  loaded: the manager log and the Config pages name the problem, and nothing that needs the
  settings works until the file is fixed.
- `UI_PASSWORD` shorter than 10 characters stops the manager: set a longer one.
- This release changes the runner image, so updating restarts the game once.
