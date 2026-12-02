# Players

Everything that talks to players or acts on them is on the Players page, in the sections Online,
Known players, Bans, Whitelist and Priority queue. Moderators and above may use all of it, see
[Users and roles](users-and-roles.md). Scheduled messages are set under Config → Messages, see
[Configuration](configuration.md#messages).

## Online

The players on the server with name, ping and the time they joined; a player still in the lobby
is marked "Lobby". The field above the list sends a message to everyone in game. Per player:

- **Message**: a message to this player alone.
- **Kick**: removes the player, with an optional reason shown to them.
- **Ban**: opens the ban dialog for this player.

The list comes from RCon's `players` command every 15 seconds and is kept current in between by
the messages BattlEye sends when it names a player's GUID and when a player leaves. A player
counts as online once BattlEye has named the GUID, verified or not. Kick, ban and a message to one
player first check that the slot still holds that player, since slots are reused.

## Known players

Every player seen joining or leaving, by BattlEye GUID, with the names used and the first and
last time seen; the newest 5000 are kept. Search by name or GUID. **Ban** bans a player who is not
online. The manager keeps no IP addresses, here or anywhere else.

## Bans

Bans have one source, BattlEye's list in `battleye/bans.txt`, shown with the GUID or IP address,
the player's name where known, the time left and the reason.

- **Add ban** takes a BattlEye GUID or a Steam64 ID, which is converted to the GUID, a duration
  (1 hour, 1 day, 7 days, 30 days or Permanent) and a reason shown to the player. A player who is
  online is banned in their slot, which kicks them.
- **Unban** removes an entry. It is refused when the list has changed in between.
- IP bans are listed and can be removed, but not created.

While RCon is connected, bans go through BattlEye; while the server is stopped, the file is read
and written directly.

## Whitelist

The game's own `whitelist.txt`, edited in place. Add a player by Steam64 ID or by the 44-character
player ID from the admin log (`.ADM`), with an optional note. A Steam64 ID is converted to the
player ID and kept at the start of the entry's comment, so the list can show it. Other lines in
the file, such as the stock header, stay.

**Only whitelisted players can join** switches the whitelist on or off. It is the
`enableWhitelist` entry of `serverDZ.cfg` and takes effect with the next start.

## Priority queue

The game's own `priority.txt`: Steam64 IDs of players who skip the login queue. Add and remove
IDs here.

## Reference: player API

All routes are under `/api/players/` and need the players permission.

| Route | Purpose |
| --- | --- |
| `GET /api/players/known?q=` | Search the known players (at most 100 results). |
| `POST /api/players/message` | `{ message }` to everyone. |
| `POST /api/players/<slot>/message` | `{ guid, message }` to one player. |
| `POST /api/players/<slot>/kick` | `{ guid, reason }`. |
| `GET /api/players/bans` | The ban list. |
| `POST /api/players/bans` | `{ player, minutes, reason }`; `player` is a GUID or Steam64 ID, `minutes: 0` is permanent. |
| `DELETE /api/players/bans/<index>?id=` | Removes entry `index`; `id` is the GUID or IP address it must still hold. |
| `GET /api/players/whitelist` | `{ enabled, entries }`. |
| `PUT /api/players/whitelist` | The whole list as `[{ id, note }]`. |
| `PUT /api/players/whitelist/enabled` | `{ enabled }` sets the switch. |
| `GET /api/players/priority` | The priority queue. |
| `PUT /api/players/priority` | The whole queue as a list of Steam64 IDs. |

The whitelist's player ID is the URL-safe Base64 of the SHA-256 of the Steam64 ID. In
`priority.txt` the Steam64 IDs are separated by `;`. In-game messages are cut to one line of 200
characters.
