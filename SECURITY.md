# Security policy

## Supported versions

Security fixes go into the latest release only. Update to it before reporting, if you can.

## Reporting a problem

Open an [issue](https://github.com/Krischan-Klug/dayz-server-manager/issues), as for any other
bug; there is no separate private channel. Describe what an attacker can do, what they need for it
(no account, a moderator account, access to the game server, ...) and how to reproduce it. Leave
out passwords, Steam credentials, server addresses and other real data.

If you have a fix, a pull request that names the issue is welcome.

Issues and pull requests are gone through in batches, so an answer can take a while. Fixes are
released as patches, which may combine or rework several reports and pull requests; their authors
are credited.

## Scope

The manager and the runner in this repository. The DayZ server, BattlEye, SteamCMD and Workshop
mods are not, but how the manager handles what they write or send is. What the deployment notes
already state as a limit, such as what the game process can change in the shared data volume
([Architecture](docs/architecture.md#what-the-game-can-change)), is known; a way past it is not.
