# Deploying

How to run an instance on a server that is reachable from the internet: what to set before the
first start, how to put the UI behind a reverse proxy with HTTPS, which ports to open, and what
the manager does to protect itself.

## Before the first start

- **Set `UI_PASSWORD`.** Without it, the first visitor of the UI becomes the owner in the setup
  wizard. See [Users and roles](users-and-roles.md#the-first-owner).
- Set `TRUST_PROXY` to match your reverse proxy, see [below](#reverse-proxy).
- Set anything else from `.env.example` that differs from the defaults, see
  [Getting started](getting-started.md#settings-in-env).

## Any Docker host

Use `compose.yaml` as it is. The `manager` service only exposes port 8080 to the compose network;
publish it through a reverse proxy with HTTPS. `compose.override.yaml` publishes the UI on
`127.0.0.1:${UI_PORT}` for local use; Docker Compose loads it automatically next to
`compose.yaml`, deployments that name `compose.yaml` explicitly skip it.

The game ports are published by the `server` service. Open in the firewall:

- the UDP range of `SERVER_PORTS` (default `2302-2305`),
- the UDP `QUERY_PORT` (default `27016`).

RCon is never published.

The game has priority over the manager: `compose.yaml` gives the `server` service eight times the
CPU weight of the `manager` (`cpu_shares` 4096 against 512), and makes the manager the first
process the kernel ends when memory runs out (`oom_score_adj`). This only matters when the machine
is short of CPU or memory, for instance while a backup compresses or SteamCMD downloads.

A stop of the `server` container can take up to 11 minutes (`stop_grace_period`), because the
game gets up to 10 minutes to save before it is killed, see
[Architecture](architecture.md#stopping). A platform that stops containers with a shorter timeout
of its own cuts that short.

## Coolify

1. Create a resource with the build pack **Docker Compose** and the file `compose.yaml`.
2. Set the environment: `UI_PASSWORD`, `TRUST_PROXY=1`, and whatever else from `.env.example`
   differs from the defaults.
3. Give the `manager` service a domain on port `8080`.
4. Open the UDP range of `SERVER_PORTS` and the UDP `QUERY_PORT` in the firewall.

## Reverse proxy

Two settings tell the manager about the proxy in front of it:

- **`TRUST_PROXY`**: the reverse proxies whose `X-Forwarded-For` tells the client's address,
  which the login limit counts by. A number trusts that many proxies (`1` behind a single one,
  such as Coolify's); otherwise a list of addresses or ranges, for example `10.0.0.0/8`. Unset,
  every request counts as coming from the proxy, so all clients share one login limit. Never set
  it when the manager can also be reached without the proxy: clients could then pick their own
  address.
- **`COOKIE_SECURE`**: `true` always marks the session cookie `Secure`. Unset, it is marked when
  the proxy reports HTTPS in `X-Forwarded-Proto`.

The live log is a Server-Sent Events stream (`/api/logs/live`). The manager sends
`X-Accel-Buffering: no` and a heartbeat every 25 seconds; a proxy that buffers responses or
closes idle connections sooner needs to be configured for it.

The `manager` image has a health check on `GET /api/health`.

## Security notes

- **Secrets stay with the manager.** Accounts, users, the session key and hooks live in the
  `/secrets` volume, which only the `manager` container mounts; the game process, which runs mods
  and their scripts, cannot read them. They are never exported and never sent to the browser.
  See [Architecture](architecture.md#volumes).
- **No IP addresses** are kept, in the player list or anywhere else, and none are sent to hooks.
- **Headers**: every response carries a Content Security Policy (scripts, styles and data from
  the manager only, images also from Steam's Workshop preview hosts, no framing),
  `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`.
- **Cross-site requests**: requests that change something are refused unless they come from the
  UI itself (`Sec-Fetch-Site: same-origin`, or a matching `Origin`). Clients that send neither,
  such as scripts, still need the session cookie. The cookie is `HttpOnly` and `SameSite=Strict`.
- **Login limits**: wrong passwords are limited to 10 per client address in five minutes, and to
  100 from all addresses together. A wrong name takes as long to refuse as a wrong password.
- **Open routes**: routes reachable without a session accept request bodies of at most 16 KB.
  While the setup is open, the routes that make the manager talk to Steam are limited to 20
  attempts in five minutes.
- **Errors**: unexpected errors reach the browser as "Internal error, see the manager log"; the
  details are in the manager log.
- **Archives**: uploaded backups and config packages are checked entry by entry before anything
  is unpacked, see [Backups and config packages](backups-and-config-packages.md#upload).
