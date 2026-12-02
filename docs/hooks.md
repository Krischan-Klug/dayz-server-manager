# Hooks

Hooks send the server's events to other services as they happen: to a Discord channel, or as JSON
to any web address. This page covers setting them up under Config → Hooks, the events they can
send, the live status message, the kill feed, and the payload for your own services.

## Set up a hook

Config → Hooks lists the hooks, one row each: kind, name and the host it sends to, what it is sent
for in short ("All events", "Server, Player kicked and 2 more"), the last delivery since the
manager started and a switch to turn it on or off. **Add hook** and **Edit** open the form:

- **Name**: for the list.
- **Kind**: **Discord** or **Webhook**.
- **URL**: the Discord webhook URL (Discord: channel settings → Integrations → Webhooks), or any
  `http` or `https` address.
- **Secret** (webhook only): signs each request, see [Signature](#signature). **Remove secret**
  removes it.
- **Live status message** (Discord only): see [below](#live-status-message).
- **Events**: **All events**, or by group (Server, Updates, Data, Players, Config, System): a group's
  checkbox takes all of its events, **Choose** opens it to pick single ones.

**Test** in a row sends a test event through the hook and shows the outcome, also as the row's
last delivery. **Remove** deletes a hook. After saving, the URL and the secret are never shown again, only the URL's
host; they are kept in the manager's secrets volume because Discord webhook URLs carry a token.

## Events

A hook can subscribe to every event of the history and to three player signals that the history
does not keep.

| Event | Label | Group | Colour in Discord |
| --- | --- | --- | --- |
| `started` | Server started | Server | green |
| `stopped` | Server stopped | Server | grey |
| `restarted` | Server restarted | Server | green |
| `crashed` | Server crashed | Server | red |
| `start-failed` | Start failed | Server | red |
| `killed` | Server killed | Server | red |
| `unresponsive` | Server not responding | Server | amber |
| `responsive` | Server responds again | Server | green |
| `updated` | Updated | Updates | green |
| `update-failed` | Update failed | Updates | red |
| `backup` | Backup created | Data | grey |
| `restored` | Backup restored | Data | amber |
| `imported` | Config imported | Data | amber |
| `wiped` | World wiped | Data | amber |
| `kicked` | Player kicked | Players | amber |
| `banned` | Player banned | Players | amber |
| `unbanned` | Player unbanned | Players | grey |
| `player-joined` | Player joined | Players | grey |
| `player-left` | Player left | Players | grey |
| `player-killed` | Player killed | Players | amber |
| `changed` | Config changed | Config | grey |
| `disk-low` | Low disk space | System | amber |

`player-joined` and `player-left` come from RCon, `player-killed` from the admin log, see
[Kill feed](#kill-feed). The test event is `test`.

## Discord

A Discord hook posts one embed per event: the event's label as title, its text, the user who
caused it in a "By" field, a colour by severity, the server name and the time. It never mentions
anyone.

### Live status message

With **Live status message** on, the hook keeps one message in the channel up to date: the server
name, state, players, game build and the next planned restart with its reasons. The manager
creates the message and then edits it, at most once a minute and only when something changed.
When the message was deleted in Discord, a new one is created. A new URL starts a new message.
Stopping the manager sends nothing, so the message keeps its last state.

## Kill feed

While a hook subscribes to `player-killed`, the manager follows the newest admin log
(`profiles/*.ADM`) of the running server every 5 seconds for player deaths: killed by a player
(with weapon and distance), killed by infected or animals, died otherwise, suicide. Positions and
IDs are never sent. This is the only game log the manager parses.

The admin log needs the launch argument `-adminlog`, which is in the default `launchArgs`, see
[Configuration](configuration.md#reference-instanceyaml).

## Delivery

- Each hook has its own queue and sends one request at a time, in order. When more than 100
  requests are waiting, the oldest is dropped.
- Each request has a 10 second timeout and up to three attempts: again after no answer, after a
  5xx, or after a 429 once the time it asks for has passed (at most a minute).
- Redirects are not followed; a redirect counts as a failure.
- The list shows each hook's last delivery since the manager started, with the HTTP status or the
  reason it failed.

## Reference: webhook payload

A webhook receives a `POST` with `Content-Type: application/json` and
`User-Agent: dayz-server-manager`:

```json
{
  "event": "player-killed",
  "text": "PlayerA was killed by PlayerB with M4-A1 from 120 m",
  "at": "2026-01-01T12:00:00.000Z",
  "instance": "My Server",
  "data": { "victim": "PlayerA", "killer": "PlayerB", "weapon": "M4-A1", "distance": 120.46 }
}
```

`instance` is the server name. `data` holds structured fields where there are any; it never
contains an IP address.

| Event | Fields in `data` |
| --- | --- |
| `player-joined`, `player-left` | `name`, `guid` |
| `player-killed` | `victim`, and where known `killer`, `weapon`, `distance` (metres) |
| `kicked` | `name`, `guid`, `reason` if given |
| `banned` | `guid`, `name` if known, `minutes` (`0` is permanent), `reason` if given |
| `unbanned` | `guid` and `name` if known; nothing for an IP ban |
| `crashed` | `report`: the file name of the crash report, if one was written |
| `backup` | `backup`: the file name |
| `restored` | `backup`, `parts` |
| `wiped` | `scope`: `players`, `world` or `all` |
| `updated` | `build` for a game update, `mods` (Workshop IDs) for mod updates |
| `changed` | nothing but `by`: the text says what changed, never a value such as a password, key or URL |
| any | `by`: the user whose request caused the event, see [Users and roles](users-and-roles.md#audit) |

### Signature

With a secret set, each request carries `X-Signature-256: sha256=<hex>`, the HMAC-SHA256 of the
raw body with the secret. Compute it over the body exactly as received and compare in constant
time.

## Reference: API

All routes need the config permission. A hook is returned with the host of its URL and
`secretSet`, never with the URL or the secret.

| Route | Purpose |
| --- | --- |
| `GET /api/hooks` | List hooks. |
| `POST /api/hooks` | `{ name, kind, url, events, enabled, secret?, status? }`: create a hook. |
| `PUT /api/hooks/<id>` | Change a hook; left-out fields stay, an empty `secret` removes it. |
| `DELETE /api/hooks/<id>` | Remove a hook. |
| `POST /api/hooks/<id>/test` | Send a test event; answers with the delivery. |

The types are in `src/shared/hooks.ts`.
