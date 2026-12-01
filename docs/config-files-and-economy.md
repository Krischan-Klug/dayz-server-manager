# Config files and economy

The server's own configuration files are edited under Config → Files, the loot and event tables
of mods under Config → Economy, and the config check on the Overview checks both before
they reach the server. This page covers all three. Mission and `serverDZ.cfg` settings are on
[Configuration](configuration.md#game-settings).

## Files

Config → Files shows the server's configuration as one tree with the real file names, paths
relative to the server folder. **Filter** narrows the tree; **New file** creates a file in the
mission or in `profiles/`. Select a file to edit it; files that are too large or not text cannot
be opened.

The tree holds the current mission (`mpmissions/<mission>/`) and `profiles/`. The files on the
server are the truth: the manager reads, writes and deletes them in place and keeps no copy, and
mods write to the same files at runtime (upgraded settings, trader stock, roles assigned in game).
The game reads most files at start, so an edit takes effect with the next start. Files that a mod
writes itself are best edited while the server is stopped, since the mod may overwrite them while
it runs or when it shuts down.

A game update through SteamCMD would replace the files of a mission Steam ships, such as
`dayzOffline.chernarusplus`. While SteamCMD installs or updates the game, the current mission
folder is therefore set aside (`server/mpmissions.aside/`) and put back afterwards in place of
whatever the update delivered there. If the manager stops in between, it puts the folder back
when it comes up again. On a first install there is no mission folder yet, and the delivered one
is used. Mission files cannot be changed during the update.

Runtime data is not shown: the world state folders `storage_*`, and logs and dumps (`.log`,
`.RPT`, `.ADM`, `.mdmp`). Other mission folders are not shown either.

Saving an XML or JSON file that is not well-formed is refused with the line and the problem. The
dialog "This file is not well-formed" offers **Save anyway**, since some mods read files the
strict parsers reject.

## Economy files

Mods bring their own loot, event and spawnable-type tables. Instead of pasting them into the
mission's `db/types.xml`, Config → Economy keeps each mod's files in the mission folder
`mods/<folder name>/` and registers them in `cfgeconomycore.xml`. That file stays the single
source of truth for which files the game loads; the manager edits only its `<ce>` blocks and
keeps no state of its own. A folder belongs to a mod only by its name; there is no other link.

The **Economy files** card lists every registered file with its group, the type it is loaded as
and its number of entries. Filter by **Group**, by **Loaded as** and by name; **Clear filters**
resets them. A group is a mod of the mod list, also one without files yet, or any other
registered folder. **Open** shows a file under Config → Files; **Remove** deletes it and removes
its registration. A file that is registered but missing is marked "missing".

- **Add a mod's own files**: select the mod's group. The XML files it ships in its Workshop
  download are listed under "In the Workshop download"; **Add** copies one into the mod's folder
  and registers it. The type is read from the file's root element.
- **Upload files**: **Add files** uploads XML files from your computer into the selected group;
  with all groups shown, pick the group in "Add files to …" first.
- **Files that cannot be loaded separately**, above all `cfgeventspawns.xml`, are not added. The
  list names the mission file to merge them into by hand.
- **Move a folder into a mod's folder**: a registered folder that is not a mod's folder, for
  instance one a mission brings along, can be moved as a whole with "Move to mod …" and **Move**.
  Its files are moved to `mods/<folder name>/` and registered there in their order and with their
  types; the old folder and its `<ce>` block are removed. Nothing moves when a file of the same
  name is already there.

### Vanilla items

The **Vanilla items** card compares the mission with the stock missions SteamCMD installs with
the server (Chernarus, Livonia, Sakhal and Nasdara, except the instance's own mission), so the
comparison always matches the installed game version. **Show** lists the loot types a game update
introduced that the mission lacks; **Add** puts them into a new economy file under `vanilla/`.
The stock tables also contain entries the game itself ignores; comment those out, and the
comparison treats them as left out on purpose.

## Config check

The config check checks the config files as the server will run with them; its result is the
status in the header of the Overview's [Activity](logs-and-monitoring.md#activity) card. It only
reads and reports; it never changes a file. It runs again after every server start, and the
refresh button next to the status runs it on request. At each start its result is also written to the manager
log; it does not stop the start.

It reports:

- XML and JSON that is not well-formed, in the mission and in `profiles/`.
- A missing mission folder or `cfgeconomycore.xml`.
- Files registered in `cfgeconomycore.xml` that do not exist in exactly that spelling, or whose
  content does not match the type they are registered as.
- Loot types defined more than once. The game uses the definition it loads last.
- Usage, value, category, tag and user flags that `cfglimitsdefinition.xml` or
  `cfglimitsdefinitionuser.xml` do not define. The game ignores them.
- A shutdown message in `db/messages.xml`, which would stop the server next to the restarts the
  manager plans.
- Mods that load before a mod they require, or require one that is not in the mod list.
