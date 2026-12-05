# Deploying

Running an instance on a machine that other machines reach: from the internet, or in your own
network. The `.env` settings are described in [Getting started](getting-started.md#settings-in-env).

## Before the first start

- Set `UI_PASSWORD` (at least 10 characters). Without it, the setup is protected only by the setup
  code in the manager log, see [Users and roles](users-and-roles.md#the-first-owner).
- Set `TRUST_PROXY` to match your reverse proxy, see [below](#reverse-proxy).
- Set `TZ` to your time zone; without it the restart times are in UTC.
- Open the UDP range of `SERVER_PORTS` (default `2302-2305`) and the UDP `QUERY_PORT` (default
  `27016`) in the firewall. RCon and the runner are never published.

## Any Docker host

Use `compose.yaml` as it is. The `manager` service only exposes port 8080 to the compose network;
publish it through a reverse proxy with HTTPS. `compose.override.yaml` publishes the UI on
`${UI_BIND}:${UI_PORT}` for local use, `127.0.0.1:8080` by default; Docker Compose loads it
automatically, and deployments that name `compose.yaml` explicitly skip it.

The game has priority over the manager: the `server` service has eight times the CPU weight of the
`manager` (`cpu_shares` 4096 against 512), and the manager is the first process the kernel ends
when memory runs out (`oom_score_adj`). This matters only when the machine is short of CPU or
memory, for instance while a backup compresses or SteamCMD downloads. Neither service has a memory
limit, since what a DayZ server needs depends on the map, the mods and the players; `compose.yaml`
shows where to set one (`mem_limit`).

A stop of the `server` container can take up to 11 minutes (`stop_grace_period`), since the game
gets up to 10 minutes to save, see [Running the server](server.md#stopping). A platform that stops
containers with a shorter timeout of its own cuts that short.

## In your own network

For a server at home that you manage from another computer, `UI_BIND` publishes the UI on another
address of the machine: its address in your network, or `0.0.0.0` for all of its addresses.

- The connection is plain HTTP: the password and the session cookie cross the network unencrypted.
  Use it in a network you trust (LAN, VPN) and never as the way in from the internet; there, keep
  `127.0.0.1` and put a reverse proxy with HTTPS in front.
- A port that Docker publishes is open past host firewalls such as `ufw`. On a machine with a
  public address, `0.0.0.0` puts the UI on the internet even when the firewall has no rule for it.
- Leave `TRUST_PROXY` and `COOKIE_SECURE` unset: there is no proxy to trust, and a browser does not
  keep a `Secure` cookie it got over HTTP, so signing in would have no effect.

## Coolify

1. Create a resource with the build pack **Docker Compose** and the file `compose.yaml`.
2. Set the environment: `UI_PASSWORD`, `TRUST_PROXY=1`, and whatever else differs from the
   defaults.
3. Give the `manager` service a domain on port `8080`.
4. Open the game ports in the firewall as above.

A deployment recreates only the manager while `runner/` is unchanged, so the game keeps running.
This relies on the fixed image name of the `server` service in `compose.yaml`: for a service built
without one, Coolify tags the image with the commit, and each deployment would restart the game.

## Reverse proxy

- **`TRUST_PROXY`**: the reverse proxies whose `X-Forwarded-For` gives the client's address, which
  the login limit counts by. A number trusts that many proxies (`1` behind a single one, such as
  Coolify's); otherwise a list of addresses or ranges, for example `10.0.0.0/8`. Unset, every
  request counts as coming from the proxy, so all clients share the limit of each name. Never set it when
  the manager can also be reached without the proxy: clients could then pick their own address.
- **`COOKIE_SECURE`**: `true` always marks the session cookie `Secure`. Unset, it is marked when the
  proxy reports HTTPS in `X-Forwarded-Proto`.
- The live log is a Server-Sent Events stream (`/api/logs/live`). The manager sends
  `X-Accel-Buffering: no` and a heartbeat every 25 seconds; a proxy that buffers responses or
  closes idle connections sooner must be configured for it.
- Both images have a health check: the manager's asks `GET /api/health`, the runner's its own
  `GET /health`. Healthy means that the manager or the runner answers, not that the game runs: a
  stopped game is a normal state.

## Security

- **Secrets** live in the `/secrets` volume and SteamCMD with its saved Steam login in the `/steam`
  volume; only the `manager` service mounts them, so the game process can neither read them nor
  replace SteamCMD. The game can still change what lies in the shared data volume: the instance
  settings, the content, the history and the archives, see
  [What the game can change](architecture.md#what-the-game-can-change).
- **Containers** run as an unprivileged user, without any Linux capability
  (`cap_drop: [ALL]`) and with `no-new-privileges`. The Docker socket is not mounted.
- **No IP addresses** are stored by the manager or sent to hooks. The game's and BattlEye's own
  output, which the live log and the log files show to every signed-in user and of which a crash
  report keeps the last lines, can contain the addresses of players.
- **Headers**: every response but the live log stream carries a Content Security Policy (scripts,
  styles and data from the manager only, images also from Steam's Workshop preview hosts, no
  framing), `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`.
- **Cross-site requests**: requests that change something are refused unless they come from the UI
  itself (`Sec-Fetch-Site: same-origin`, or a matching `Origin`). Clients that send neither, such
  as scripts, still need the session cookie, which is `HttpOnly` and `SameSite=Strict`.
- **Passwords** are stored as scrypt hashes (N = 2^15, r = 8, p = 3, 32 MiB each); the parameters
  are part of each hash.
- **Login limits**: 10 wrong passwords per client address and name in five minutes, 100 from all
  addresses together; reaching that ceiling is logged once per five minutes. A wrong name takes as
  long to refuse as a wrong password. Existing sessions are not affected by the limits.
- **Sessions** last 30 days. Signing out removes the cookie from that browser; "Sign out
  everywhere" ends every session of the user, also a cookie copied elsewhere.
- **Setup**: without `UI_PASSWORD`, the setup wizard needs the setup code from the manager log, see
  [Users and roles](users-and-roles.md#the-first-owner).
- **Open routes** (reachable without a session) accept bodies of at most 16 KB. While the setup is
  open, the setup routes are limited to 20 attempts in five minutes, wrong setup codes included.
- **Hooks** to this machine or a private network are refused unless `ALLOW_PRIVATE_HOOKS=true`, see
  [Hooks](hooks.md).
- **Errors**: unexpected errors reach the browser as "Internal error, see the manager log".
- **Archives**: uploads are checked entry by entry before anything is unpacked, see
  [Upload](backups-and-config-packages.md#upload).
