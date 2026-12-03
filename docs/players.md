# Players

Everything on the Players page goes through BattlEye RCon or the game's own files. Moderators and
above may use all of it. The manager keeps no IP addresses, here or anywhere else.

## Online

The list comes from RCon's `players` command every 15 seconds and is kept current in between by
BattlEye's messages about joins and leaves. A player counts as online once BattlEye has named the
GUID, verified or not. Kick, ban and a message to one player first check that the slot still holds
that player, since slots are reused.

## Known players

Every player seen joining or leaving, by BattlEye GUID, with the current name and up to 10 earlier
ones, and the first and last time seen; the newest 5000 players are kept in `players.json`. A known player can be banned
while offline.

## Bans

Bans have one source: BattlEye's list in `battleye/bans.txt`. While RCon is connected, bans go
through BattlEye; while the server is stopped, the file is read and written directly.

- A ban takes a BattlEye GUID or a Steam64 ID, which is converted to the GUID. A player who is
  online is banned in their slot, which kicks them.
- Unban is refused when the list has changed in between.
- IP bans are listed and can be removed, but not created.

## Whitelist and priority queue

Both are the game's own files in the server folder, edited in place.

- **`whitelist.txt`**: entries are player IDs, the URL-safe Base64 of the SHA-256 of the Steam64 ID
  (the 44-character ID of the admin log). A Steam64 ID entered in the UI is converted and kept at
  the start of the entry's comment, so the list can show it. Other lines, such as the stock header,
  stay. The switch **Only whitelisted players can join** is the `enableWhitelist` entry of
  `serverDZ.cfg`, in whatever case it is spelled under Game settings, and takes effect with the
  next start. It changes only that entry of `content.yaml`, and is refused while a hand edit has
  left `instance.yaml` or `content.yaml` invalid.
- **`priority.txt`**: Steam64 IDs of players who skip the login queue, separated by `;`.

## In-game messages

Every text sent into the game goes through one sender: messages from this page, the welcome and
recurring messages (Config → Messages) and the [restart warnings](server.md#planned-restarts). It
replaces placeholders and cuts the text to one line of 200 characters.

- **Welcome**: sent to each player who joins, to that player alone. Empty sends nothing.
- **Recurring**: to everyone, each every so many minutes counted from the server start. Skipped
  while nobody is online and while a planned restart is closer than its last warning.

| Placeholder | Replaced with | Where |
| --- | --- | --- |
| `{players}`, `{maxPlayers}` | Players online, max players | Everywhere |
| `{serverName}` | Server name | Everywhere |
| `{nextRestart}` | Time of the next planned restart, `HH:MM`, `-` without a plan | Everywhere |
| `{minutes}` | Minutes until the restart | Restart warning |
| `{reason}` | Reasons, such as "scheduled restart" or "game update" | Restart warning |
| `{name}` | The player's name | Welcome |
