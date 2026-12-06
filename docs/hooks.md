# Hooks

Hooks send the server's events to other services as they happen: a Discord channel through its
webhook URL (channel settings → Integrations → Webhooks), or JSON to any `http` or `https`
address. Each hook has its own selection of events. The event list and the webhook payload are in
the [reference](reference.md#events).

A hook can subscribe to every event of the history and to three player signals the history does
not keep: `player-joined`, `player-left` (from RCon) and `player-killed` (from the
[kill feed](#kill-feed)).

URLs and secrets are kept in the secrets volume, because Discord webhook URLs carry a token. After
saving they are never shown again, only the URL's host.

A URL whose host is or resolves to an address of this machine or a private network (loopback,
`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`, link-local, IPv6 unique local)
is refused, so a hook cannot reach the services next to the manager, such as the runner or a
cloud's metadata service. For a service in your own network, set `ALLOW_PRIVATE_HOOKS=true` in
`.env`. The check runs when the URL is saved; a name that later resolves elsewhere is not checked
again.

## Discord

A Discord hook posts one embed per event: the event's label as title, its text, the user who caused
it in a "By" field, a colour by severity, the server name and the time. It never mentions anyone.

**Live status message**: the hook keeps one message in the channel up to date with the server
name, state, players, game build and the next planned restart with its reasons. The manager
creates it and then edits it, at most once a minute and only when something changed. A message
deleted in Discord is created anew; a new URL starts a new message. Stopping the manager sends
nothing, so the message keeps its last state.

## Webhook

A webhook receives each event as a JSON `POST`, see the [payload](reference.md#webhook-payload).
With a secret set, each request carries two headers:

- `X-Signature-Timestamp`: when the request was made, in unix seconds.
- `X-Signature-256: sha256=<hex>`: the HMAC-SHA256 with the secret of the timestamp, a `.` and the
  raw body (`<timestamp>.<body>`).

Compute it over the body exactly as received, compare in constant time, and refuse a timestamp
older than a few minutes, so a recorded request cannot be replayed. Retries keep the timestamp of
the first attempt, at most about a minute and a half earlier.

## Kill feed

While a hook subscribes to `player-killed`, the manager reads the newest admin log
(`profiles/*.ADM`) of the running server every 5 seconds for player deaths: killed by a player
(with weapon and distance), by infected or animals, died otherwise, suicide. Positions and IDs are
never sent. It is one of the two exceptions to the rule that the manager does not analyse game logs,
see [Game logs](architecture.md#game-logs). It needs the admin log (launch argument `-adminlog`, on
by default), see [Logging](server.md#logging).

## Delivery

- Each hook has its own queue and sends one request at a time, in order. Beyond 100 waiting
  requests the oldest is dropped.
- Each request has a 10 second timeout and up to three attempts: again after no answer, after a
  5xx, or after a 429 once the time it asks for has passed (at most a minute).
- Redirects are not followed and count as a failure.
- The list shows each hook's last delivery since the manager started; **Test** sends a `test`
  event and shows the outcome there too.
