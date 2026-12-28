# Reference

The HTTP API, the events with their webhook payload, and the archive layouts. The types are in
`src/shared/types.ts`, for events `src/shared/events.ts` and for hooks `src/shared/hooks.ts`. The `instance.yaml` keys and the files
of an instance are in [Architecture](architecture.md#volumes-and-files).

## API

Every `/api` route declares who may use it, and the manager refuses to start with a route that
does not. The levels are `public`, `session` (any signed-in user), `setup` (anyone while the
first-run setup is open, afterwards the `accounts` permission) and the
[permissions](users-and-roles.md#roles). A request without a valid session gets `401`, one the
role does not allow `403`. Errors are `{ error }`. Bodies are JSON, at most 1 MB (16 MB for file
contents, 16 KB on routes open without a session); archive uploads are the raw
`application/gzip` file. Routes answering `202` start a long operation whose outcome shows in
`GET /api/status`. `PUT` replaces a resource as a whole, `PATCH` changes the fields it is given.

What a change answers:

- **The thing it created or changed, as the API reads it elsewhere.** An item as its list shows it
  (a user, a hook, a config package, an uploaded backup); a resource that is read as a whole as its
  `GET` answers it (the session, the accounts, the config, the economy files, the whitelist, the
  priority queue, the staged package). A saved file answers only its new `revision`, not the text
  it was sent.
- **`{ ok: true }`** for everything that leaves nothing to read back: a deletion, a password, a
  message, kick or ban sent to the game, a check that passed, a restart planned or cancelled, and
  an operation that answers `202`.
- **What came back** for a request that asks the game or Steam: RCon, an update check, a hook
  test.

### Session, setup, accounts and users

| Route | Access | Purpose |
| --- | --- | --- |
| `GET /api/health` | public | `{ ok: true }`, for the container health check. |
| `GET /api/session` | public | `{ user: { name, role, builtIn } \| null, setupRequired, builtInOwner, version }` |
| `POST /api/session` | public | Sign in with `{ name, password }`: sets the session cookie. |
| `DELETE /api/session` | session | Sign out: removes the session cookie from this browser. |
| `DELETE /api/session/all` | session | Ends all of the caller's sessions. |
| `PUT /api/session/password` | session | `{ current, next }`: the caller's own password; not for the built-in owner. |
| `GET /api/setup` | setup | `codeRequired` and whether server and SteamCMD are installed. Prints the setup code to the log again while it is required. |
| `POST /api/verify/steam` | setup | Signs in to Steam with `{ username, password, code? }`, nothing else. |
| `GET /api/verify/steam` | setup | `{ progress }`: the step a running Steam check is at (downloading SteamCMD, SteamCMD updating itself, signing in), `null` without one. Never a line of SteamCMD's output. |
| `POST /api/verify/api-key` | setup | `{ key, code? }`: one Workshop search with it. |
| `POST /api/setup` | setup | Saves the wizard, `{ code?, owner?, steamUsername, steamPassword, steamApiKey }`, and signs in; answers the session. Nothing is installed or started. `409` once set up. |
| `GET /api/accounts` | accounts | The Steam account name and which secrets are set, never their values. |
| `PATCH /api/accounts` | accounts | `{ steam?: { username, password }, steamApiKey?, adminPassword? }`, checked like in the wizard; an empty key or admin password removes it. Steam failures give `422` with Steam's reason. |
| `GET /api/users` | users | The users. |
| `POST /api/users` | users | `{ name, role, password }`. |
| `PATCH /api/users/<name>` | users | `{ role }` and/or `{ password }`; a new role or password ends that user's sessions, a request that changes neither changes nothing. `409` for your own role, and for your own password: that goes through `PUT /api/session/password`. |
| `DELETE /api/users/<name>` | users | Removes a user. |

### Server and monitoring

| Route | Access | Purpose |
| --- | --- | --- |
| `GET /api/status` | view | State, the running operation (`operation`, one sentence while busy or starting) and where it is (`progress`: `step`, and when known `series` `{ index, count }`, `percent` and `bytes` `{ done, total }`), players, plan and updates. |
| `POST /api/server/<action>` | server | `start`, `stop` or `restart`. `202`; `409` while another operation runs (also for the other `202` routes below), for `start` while the server runs and for `stop` while it is stopped. A mod download ahead of a planned restart is aborted for it. |
| `POST /api/restart/plan` | server | `{ minutes }` (1 to 1440): a manual restart with warnings. Answers `{ restart }`, the plan as the status shows it; `409` while the server is not running. |
| `DELETE /api/restart/plan` | server | Cancel the plan. |
| `POST /api/updates/check` | server | Ask Steam now. Answers the updates at once with `checking` set; the check finishes in the background. `409` while an operation runs. |
| `POST /api/updates/apply` | server | Restart to install what was found. |
| `POST /api/rcon` | server | `{ command }`, answers `{ response }`. |
| `GET /api/events?limit=&group=` | view | The history, newest first, 50 by default, at most 2000, optionally of one [group](#events); a crash with `report` while the report is kept. |
| `GET /api/checks` | view | The config check of the config files as they are now: `{ state: "checked", findings }`, or `{ state: "not-installed" }` or `{ state: "busy" }` while there is nothing at rest to check. |
| `GET /api/metrics?range=1h\|24h\|7d` | view | Performance samples. |
| `GET /api/logs/live` | view | Manager log and game output as Server-Sent Events, each line `{ id, at, source, text }`: the retained lines first, then live. The stream ends once the session no longer allows it (user removed, role changed, signed out everywhere, new password) or the client falls more than 1 MB behind; EventSource reconnects through the access check. |
| `GET /api/logs` | view | The log files. |
| `GET /api/logs/<name>?before=&limit=` | view | Whole lines ending at byte `before` (the end without it), 256 KB by default, at most 1 MB. |
| `GET /api/logs/<name>/search?q=` | view | First 500 matching lines. |
| `GET /api/logs/<name>/download` | view | Download a log file. |
| `GET /api/crashes/<name>` | data | A crash report as Markdown, as a download. |

A log file is named by its file name alone and accepted only while it is in the listing; links
are never followed.

### Config, mods and files

| Route | Access | Purpose |
| --- | --- | --- |
| `GET /api/config` | config | `{ instance, content, revisions }`; `422` naming the problem while a file is invalid on disk (the rest of the manager goes on with its last valid version). |
| `PUT /api/config/instance` | config | `{ revision, instance }`; `409` with `stale: true` when the file changed since that revision. |
| `PUT /api/config/content` | config | `{ revision, content }`, the same way. |
| `GET /api/missions` | config | The mission folders in `mpmissions/`. |
| `POST /api/mods/resolve` | config | `{ input }`: a Workshop link or ID, or a collection, as `{ items }`. |
| `GET /api/workshop/search?q=&page=` | config | Search the DayZ Workshop; `configured: false` without an API key. |
| `GET /api/files` | config | The tree of config files. |
| `GET /api/files/content?path=` | config | `{ content, revision }` of a file. |
| `GET /api/files/download?path=` | config | A file of the tree as a download, whatever its type or size; the version on the server. `404` when there is no such file. |
| `PUT /api/files/content` | config | `{ path, content, revision, force? }`: `revision` is the one the editor loaded, `409` with `stale: true` when the file changed since; `null` creates a file, `409` when it exists. Answers the new `revision`. Malformed XML or JSON gives `422` with `line` unless `force`. |
| `DELETE /api/files?path=` | config | Delete a file. |
| `GET /api/economy` | config | `{ mods, misc, unsorted, vanilla }`: every mod in load order with `{ id, title, folder, files, shipped }` (a shipped file is `{ path, type, entries, replaced, unused }` or `{ path, mergeInto, unused }`; `entries` as for a file, `null` where the type has no countable ones; `replaced` when the folder loads a list of that type that is not one of the download's; `unused` when it is marked as not used, see `POST /api/economy/unused`), `misc` and every other registered folder as `{ folder, files }`, and the vanilla check `{ references, missing }`. A file is `{ name, type, path, exists, entries }`; a shipped file `{ path }` with its `type` or the `mergeInto` file. |
| `POST /api/economy/files` | config | `{ modId, name, content }`: add and register a new file in the mod's folder, or in `misc/` for `modId: null`. `{ modId, path }`: add a file from the mod's Workshop download. `409` when the folder has a file of that name. |
| `POST /api/economy/preview` | config | The same bodies as `POST /api/economy/files`, but nothing is written, no event is recorded and no restart is noted. Answers `{ name, kind, entries, refusal, size, text, truncated }`: `kind` is `{ type }` for a file the game loads, `{ mergeInto }` for one to merge by hand and `null` for neither; `entries` counts the named entries of a valid file where the type has them; `refusal` is the message an add would answer with, or `null`; `text` is at most the first 400,000 characters (`truncated`), `size` the bytes of the whole file. `{ modId, path }` reads a `.xml` file of the mod's Workshop download (`404` when it is not there, `400` for any other file). |
| `POST /api/economy/unused` | config | `{ modId, path, unused }`: mark a file of the mod's Workshop download as not used (`unused: true`) or as used again. The mark is kept on the mod in `content.yaml` as `unusedEconomyFiles`, and no restart is noted. Answers the economy as `GET /api/economy` does. `404` when the mod is not in the mod list, or the file is not in the download; `400` for a file that is not `.xml`; `422` while `content.yaml` is not valid. Taking a mark back always works, also after the file is gone. |
| `DELETE /api/economy/files?folder=&name=` | config | Delete a file and its registration. |
| `POST /api/economy/folders/move` | config | `{ from, modId }`: move a folder's files into the mod's folder, or into `misc/` for `modId: null`. `409`, and nothing moved, when a name is taken there. |
| `POST /api/economy/vanilla` | config | Add the missing vanilla types as a new file in `misc/`. |
| `GET /api/loot` | config | `{ files, lists }`: the types files of the mission that exist (`db/types.xml`, then the registered ones) as `{ path, name, entries }`, and the names `cfglimitsdefinition.xml` defines (`categories`, `usages`, `values`, `tags`). |
| `GET /api/loot/types?path=` | config | `{ revision, types, duplicates }` of one file of `GET /api/loot`; `404` for any other path. A type is `{ name, nominal, lifetime, restock, min, quantmin, quantmax, cost, flags, category, usage, value, tag }`, a number or `flags` null when the file does not set it. |
| `PATCH /api/loot/types` | config | `{ path, revision, set, remove }`: `set` replaces the type of that name (the last one) or adds it, `remove` deletes types by name; nothing else in the file changes. Answers like `GET`. `409` with `stale` when the file changed since `revision`, `400` for a name with `"`, `<`, `>` or `&` or a name in both lists. |

### Mod modules

See [Mod modules](mod-modules.md). Each route answers `409` while its mod is not in the mod list. A
change is written at once while the server is down and answers as listed; while it runs, it stops
the server, writes and starts it again, and answers `202` (`409` while another operation runs).

| Route | Access | Purpose |
| --- | --- | --- |
| `GET /api/modules/:module/settings` | config | The module's settings (`expansion`, `bbp`): `{ pages, files }`. Each page `{ id, title, help?, files, sections }`, each section `{ title, help?, file?, fields }` with the fields described in [Mod modules](mod-modules.md#settings-pages); each file `{ id, path, state, error?, revision?, data? }`, `state` `ok`, `missing` or `invalid`. |
| `PUT /api/modules/:module/settings` | config | `{ changes, revisions }`: each change `{ file, path, value }`, `revisions` by file. `400` for an unknown or read-only setting or a value its field refuses, `409` with `stale: true` and `file` when a file changed since its revision. Server down: answers the settings; running: `202`, saved through a restart. |
| `GET /api/modules/cot/admins` | config | `{ admins, roles }`: players with a role besides `everyone` as `{ id, steam64, name, roles }`, and the roles there are. |
| `POST /api/modules/cot/admins` | config | `{ steam64, roles }`: give a player roles; `409` when the player has one already. Answers the list. |
| `PUT /api/modules/cot/admins/:id` | config | `{ roles }`: the player's roles besides `everyone`. Answers the list. |
| `DELETE /api/modules/cot/admins/:id` | config | Leave the player with `everyone` only; the file stays. Answers the list. |

### Hooks

A hook is returned with the host of its URL and `secretSet`, never with the URL or the secret.

| Route | Access | Purpose |
| --- | --- | --- |
| `GET /api/hooks` | config | List hooks. |
| `POST /api/hooks` | config | `{ name, kind, url, events, enabled, secret?, status? }`. |
| `PATCH /api/hooks/<id>` | config | Left-out fields stay; an empty `secret` removes it. |
| `DELETE /api/hooks/<id>` | config | Remove a hook. |
| `POST /api/hooks/<id>/test` | config | Send a `test` event; answers with the delivery. |

### Players

| Route | Access | Purpose |
| --- | --- | --- |
| `GET /api/players/known?q=&sort=` | players | Search known players by name or GUID, at most 100 results, the greatest first by `sort`: `lastSeen` (the default), `sessions` or `playtime`. `playtimeMs` counts a session still going up to now. |
| `POST /api/players/message` | players | `{ message }` to everyone. |
| `POST /api/players/<slot>/message` | players | `{ guid, message }` to one player. |
| `POST /api/players/<slot>/kick` | players | `{ guid, reason }`. |
| `GET /api/players/chat` | players | The runs, newest first: `[{ name, started, current }]`; `started` is the game's local time from the admin log's first line, or null. |
| `GET /api/players/chat/<name>` | players | The chat of a run: `{ messages: [{ at, channel?, module?, name, text }], truncated }`, the newest 5000 messages. `400` for a name that is not an admin log, `404` for one that is not listed. |
| `GET /api/players/chat/<name>/download` | players | The whole chat of a run as text. |
| `GET /api/players/bans` | players | The ban list. |
| `POST /api/players/bans` | players | `{ player, minutes, reason }`; `player` is a GUID or Steam64 ID, `minutes: 0` is permanent. |
| `DELETE /api/players/bans/<index>?id=` | players | Removes entry `index`; `id` is the GUID or IP address it must still hold. |
| `GET /api/players/whitelist` | players | `{ enabled, entries }`. |
| `PUT /api/players/whitelist` | players | The whole list as `[{ id, note }]`. |
| `PUT /api/players/whitelist/enabled` | players | `{ enabled }`; `422` naming the problem while a config file is invalid on disk. |
| `GET /api/players/priority` | players | The priority queue. |
| `PUT /api/players/priority` | players | The whole queue as a list of Steam64 IDs. |

### Backups and config packages

The routes that answer `202`, like `POST /api/server/<action>`, begin an operation and do not wait
for it: its outcome shows in the status, the log and the events. They refuse before anything has
changed, with the reason: `4xx` for a request that cannot work, then `409` while another operation
runs. Only an accepted request drops a planned restart. What only the running operation finds out
(nothing to back up yet, the server container does not answer) is its outcome: the status shows it
as the last error.

| Route | Access | Purpose |
| --- | --- | --- |
| `GET /api/backups` | data | List backups. |
| `POST /api/backups` | data | Create a manual backup. `202`. |
| `POST /api/backups/upload` | data | Upload a backup. |
| `GET /api/backups/<name>/download` | data | Download a backup. |
| `POST /api/backups/<name>/restore` | data | `{ parts }`: any of `world`, `profiles`, `access`. `202`; `404` for an unknown backup, `400` for an invalid one or a part it lacks, `409` for the world of another map. |
| `DELETE /api/backups/<name>` | data | Delete a backup. `409` while an operation runs. |
| `POST /api/world/wipe` | data | `{ scope }`: `players`, `world` or `all`. `202`. |
| `GET /api/packages` | data | The package list. |
| `POST /api/packages` | data | `{ label? }` (trimmed, at most 40 characters): create a package. `409` while an operation runs, such as a game update with the mission set aside. |
| `GET /api/packages/<name>/download` | data | Download a package. |
| `DELETE /api/packages/<name>` | data | Delete a package. `409` while an operation runs or a package is being staged. |
| `POST /api/packages/<name>/stage` | data | Stage a package of the package list; `409` while a staged package is being imported. |
| `POST /api/packages/staged` | data | Stage an uploaded package; `409` likewise. |
| `GET /api/packages/staged` | data | `{ preview }` of the staged package, `null` when none. |
| `GET /api/packages/staged/compare?path=` | data | Current and staged version of a changed file. |
| `POST /api/packages/staged/import` | data | `{ files, keepWorld }`: `files` lists the changes to take over, by path, of those the preview lists; every other file keeps this server's version. `keepWorld` moves the `storage_*` folders to the new mission on a mission change on the same map. `202`; `409` when nothing is staged or the package is still being staged or imported, `400` for a file the package does not offer. |
| `DELETE /api/packages/staged` | data | Discard the staged package; `409` likewise. |

## Events

Events in the history are also sent to hooks; the three signals at the end reach only hooks. The
table is `EVENT_INFO` in `src/shared/events.ts`. The group is the tag and filter in the Activity
card and a section of a hook's events; the colour is the severity, in the history and in Discord;
the label is the title of a Discord embed.

| Event | Label | Group | Colour | Fields in `data` |
| --- | --- | --- | --- | --- |
| `started` | Server started | Server | green | |
| `stopped` | Server stopped | Server | grey | |
| `restarted` | Server restarted | Server | green | |
| `crashed` | Server crashed | Server | red | `report`: crash report file name, if written |
| `start-failed` | Start failed | Server | red | |
| `killed` | Server killed | Server | red | |
| `unresponsive` | Server not responding | Server | amber | |
| `responsive` | Server responds again | Server | green | |
| `updated` | Updated | Updates | green | `build` for a game update, `mods` (Workshop IDs) |
| `update-failed` | Update failed | Updates | red | |
| `backup` | Backup created | Data | grey | `backup`: file name |
| `backup-failed` | Backup failed | Data | red | |
| `restored` | Backup restored | Data | amber | `backup`, `parts` |
| `imported` | Config imported | Data | grey | |
| `operation-failed` | Operation failed | Data | red | |
| `wiped` | World wiped | Data | amber | `scope`: `players`, `world` or `all` |
| `kicked` | Player kicked | Players | amber | `name`, `guid`, `reason` if given |
| `banned` | Player banned | Players | amber | `guid`, `name` if known, `minutes` (`0` permanent), `reason` if given |
| `unbanned` | Player unbanned | Players | grey | `guid` and `name` if known; nothing for an IP ban |
| `changed` | Config changed | Config | grey | see [Audit](users-and-roles.md#audit) |
| `disk-low` | Low disk space | System | amber | |
| `player-joined` | Player joined | Players | grey | `name`, `guid` (signal) |
| `player-left` | Player left | Players | grey | `name`, `guid` (signal) |
| `player-killed` | Player killed | Players | amber | `victim`, and where known `killer`, `weapon`, `distance` in metres (signal) |

Every event a request caused also has `by`, the user; what the manager notices on its own (a server that stops responding, low disk space) has none. `data` never contains an IP address. The
test event of a hook is `test`.

### Webhook payload

A `POST` with `Content-Type: application/json` and `User-Agent: dayz-server-manager`, signed as
described under [Hooks](hooks.md#webhook) when a secret is set. `instance` is the server name.

```json
{
  "event": "player-killed",
  "text": "PlayerA was killed by PlayerB with M4-A1 from 120 m",
  "at": "2026-01-01T12:00:00.000Z",
  "instance": "My Server",
  "data": { "victim": "PlayerA", "killer": "PlayerB", "weapon": "M4-A1", "distance": 120.46 }
}
```

## Archive layouts

A world backup is one `.tar.gz`, independent of the mission folder's name:

```text
backup.json          manifest, first entry: format, createdAt, reason, cleanStop, instance,
                     mission, gameBuild, mods, parts
world/storage_<n>/…  every storage_* folder of the current mission
profiles/…           mod data and config, without logs, dumps and native code
access/…             ban.txt, whitelist.txt, priority.txt, battleye/bans.txt, those that exist
```

Reasons: `restart`, `manual`, `before-restore`, `before-wipe`, `upload`. Parts: `world`,
`profiles`, `access`.

A config package:

```text
manifest.json   first entry: format, createdAt, label, automatic, instance, managerVersion,
                gameBuild, mission, mods
content.yaml    mission, mods, server mods, serverDZ.cfg entries, as the manager saves them
files/…         laid out like the server folder: the mission folder and the profiles/ config
                files, without runtime data
```

Neither may contain links or native code (`.so`, `.dll`, `.exe` and other executables and
scripts): an upload or import with one is refused, and the manager leaves them out of what it packs.
Each new archive is checked like an upload before it gets its name.
