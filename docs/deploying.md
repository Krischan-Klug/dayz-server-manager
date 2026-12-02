# Deploying

Running an instance on a machine that is reachable from the internet. The `.env` settings are
described in [Getting started](getting-started.md#settings-in-env).

## Before the first start

- Set `UI_PASSWORD`; without it the first visitor of the UI becomes the owner, see
  [Users and roles](users-and-roles.md#the-first-owner).
- Set `TRUST_PROXY` to match your reverse proxy, see [below](#reverse-proxy).
- Set `TZ` to your time zone; without it the restart times are in UTC.
- Open the UDP range of `SERVER_PORTS` (default `2302-2305`) and the UDP `QUERY_PORT` (default
  `27016`) in the firewall. RCon and the runner are never published.

## Any Docker host

Use `compose.yaml` as it is. The `manager` service only exposes port 8080 to the compose network;
publish it through a reverse proxy with HTTPS. `compose.override.yaml` publishes the UI on
`127.0.0.1:${UI_PORT}` for local use; Docker Compose loads it automatically, and deployments that
name `compose.yaml` explicitly skip it.

The game has priority over the manager: the `server` service has eight times the CPU weight of the
`manager` (`cpu_shares` 4096 against 512), and the manager is the first process the kernel ends
when memory runs out (`oom_score_adj`). This matters only when the machine is short of CPU or
memory, for instance while a backup compresses or SteamCMD downloads.

A stop of the `server` container can take up to 11 minutes (`stop_grace_period`), since the game
gets up to 10 minutes to save, see [Running the server](server.md#stopping). A platform that stops
containers with a shorter timeout of its own cuts that short.

## Coolify

1. Create a resource with the build pack **Docker Compose** and the file `compose.yaml`.
2. Set the environment: `UI_PASSWORD`, `TRUST_PROXY=1`, and whatever else differs from the
   defaults.
3. Give the `manager` service a domain on port `8080`.
4. Open the game ports in the firewall as above.

## Reverse proxy

- **`TRUST_PROXY`**: the reverse proxies whose `X-Forwarded-For` gives the client's address, which
  the login limit counts by. A number trusts that many proxies (`1` behind a single one, such as
  Coolify's); otherwise a list of addresses or ranges, for example `10.0.0.0/8`. Unset, every
  request counts as coming from the proxy, so all clients share one login limit. Never set it when
  the manager can also be reached without the proxy: clients could then pick their own address.
- **`COOKIE_SECURE`**: `true` always marks the session cookie `Secure`. Unset, it is marked when the
  proxy reports HTTPS in `X-Forwarded-Proto`.
- The live log is a Server-Sent Events stream (`/api/logs/live`). The manager sends
  `X-Accel-Buffering: no` and a heartbeat every 25 seconds; a proxy that buffers responses or
  closes idle connections sooner must be configured for it.
- The `manager` image has a health check on `GET /api/health`.

## Security

- **Secrets** live in the `/secrets` volume, which the game process cannot read, see
  [Architecture](architecture.md#volumes-and-files).
- **No IP addresses** are kept anywhere or sent to hooks.
- **Headers**: every response carries a Content Security Policy (scripts, styles and data from the
  manager only, images also from Steam's Workshop preview hosts, no framing),
  `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`.
- **Cross-site requests**: requests that change something are refused unless they come from the UI
  itself (`Sec-Fetch-Site: same-origin`, or a matching `Origin`). Clients that send neither, such
  as scripts, still need the session cookie, which is `HttpOnly` and `SameSite=Strict`.
- **Login limits**: 10 wrong passwords per client address in five minutes, 100 from all addresses
  together. A wrong name takes as long to refuse as a wrong password.
- **Open routes** (reachable without a session) accept bodies of at most 16 KB. While the setup is
  open, the routes that make the manager talk to Steam are limited to 20 attempts in five minutes.
- **Errors**: unexpected errors reach the browser as "Internal error, see the manager log".
- **Archives**: uploads are checked entry by entry before anything is unpacked, see
  [Upload](backups-and-config-packages.md#upload).
