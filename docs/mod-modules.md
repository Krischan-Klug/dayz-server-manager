# Mod modules

The manager itself knows no mod. What it offers for one particular mod is a **mod module**: it
exists only while its mod is in the mod list (client or server side, by Workshop ID), and
everything it shows carries a small tag with the mod's title, so it is clear the feature comes
with a mod and not with the game.

## Modules

| Module | Mod (Workshop ID) | What it adds |
| --- | --- | --- |
| Expansion | DayZ-Expansion-Bundle (`2572331007`) | Config → Mods → Expansion: the **Chat** card. Players → Chat shows Expansion's channels. |
| Community Online Tools | `1564026768` | Config → Mods → Community Online Tools: the **Admins** card. |
| BaseBuildingPlus | `1710977250` | Config → Mods → BaseBuildingPlus: the **Base building** card. |

The status (`GET /api/status`) names the active modules in `modules`; the UI shows a module's
pages and sections only while it is active. Its routes always exist, so that their access levels
are checked when the manager starts, and answer `409` "&lt;mod&gt; is not in the mod list" while it is
not active. All of them need the `config` permission.

### Expansion: Chat

From `profiles/ExpansionMod/Settings/`:

| Setting | File and key |
| --- | --- |
| Write chat to the admin log | `LogsSettings.json` `Chat`. Expansion writes every message of its channels to the admin log, which Players → Chat reads. |
| Global channel, Party channel, Vehicle channel | `ChatSettings.json` `EnableGlobalChat`, `EnablePartyChat`, `EnableTransportChat` |
| Expansion chat window | `ChatSettings.json` `EnableExpansionChat`: Expansion's own chat window with its channels. |

### Community Online Tools: Admins

COT keeps a file per player in `profiles/PermissionsFramework/Players/` with the player's roles
and the stats it counts (play time, deaths). The roles are the files in
`profiles/PermissionsFramework/Roles/`; what each may do is set in its file, under Config → Files.

- The card lists every player with a role besides `everyone`, by name when the player is among
  the [known players](players.md#known-players), else by Steam64 ID.
- **Add admin** takes a Steam64 ID and roles. When the player has a file already, the roles go
  there; otherwise a new file named by the Steam64 ID, as COT itself writes one. A file named by the
  game's player ID, which COT makes for a player who joined without one, is used for that player
  too; such files are listed by that ID, since it cannot be turned back into a Steam64 ID.
- **Change roles** and **Remove** change only the list of roles. Remove leaves the player with
  `everyone` and keeps the file, so the stats stay.
- COT's example file `Your_Steam64_ID.json` is left alone.

### BaseBuildingPlus: Base building

Every setting of `profiles/BaseBuildingPlus/BBP_Settings.json` but the cement mixer positions
(`BBP_CementMixerLocations`, edited under Config → Files), in groups: building, attachments and
locks, raiding, tools, other. Tool lists are item class names, one a line.

## Settings files

A settings card shows chosen top-level keys of JSON files the mod writes itself, each as a
switch (`0`/`1`), a number with its bounds, or a list of names.

- Only keys the file has are shown and changed, never added; a key the file holds in another form
  is left out. Before the mod has written its file, the card says so: start the server once.
- A save changes only those values, in place: every other byte of the file stays as the mod wrote
  it (its indentation, `75.0`, no newline at the end). A changed list is written one item a line,
  indented like the file. Values are checked by their kind and bounds.
- A save names the revision of each file it was loaded from and is refused with `409` (`stale`)
  when the file changed since, as Config → Files does.
- The history records which file was saved, never a value.

## Saving while the server runs

Mods read their files when the game starts and write them while it runs, so a change to the
running server would be overwritten or never read. Every save of a module therefore follows one
rule (`changeModFiles` in `src/modules/module.ts`):

- **Server down:** the files are written at once and the answer is the new state.
- **Server running:** the save is an [operation by hand](architecture.md#operations): the route
  checks the request first, then the server is stopped cleanly, the files are read anew and
  changed, and the server is started again; the answer is `202`. The UI says **Save and
  restart** and names the players online before.
- While another operation runs, a save is refused with `409`.

## Adding a module

1. Add the module with its title and Workshop IDs to `MODULES` in `src/shared/modules.ts`.
2. Put its server part in `src/modules/<id>/`: a settings card is declared with `settingsCard`
   (`src/modules/settings.ts`) and added to `SETTINGS_CARDS` in `src/modules/routes.ts`; other
   routes are a `Routes` added to `MODULE_ROUTES` there. Every route calls `ensureActive` first and
   changes the mod's files only through `changeModFiles`.
3. Add its section to the Mods group of `ui/src/pages/Config.tsx` with `module: '<id>'`, a file
   named like the section in `ui/src/pages/config/`, and `ModTag` on its cards. A settings card is
   a `ModSettingsCard`.
4. Test it in `src/modules/`, document it here and its routes in the [reference](reference.md).
