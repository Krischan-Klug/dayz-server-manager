# Mods and config

What the server runs: Workshop mods, game settings, the config files of the mission and
`profiles/`, per-mod economy files, and the config check. All of it is content of the instance
and travels in [config packages](backups-and-config-packages.md#config-packages); changes take
effect with the [next start](server.md#what-a-start-does). Features for particular mods, such as
the settings of BaseBuildingPlus, are [mod modules](mod-modules.md).

## Mods

- **Client + Server** mods are loaded with `-mod`, **Server only** mods with `-servermod`, after
  the others. The order of each list is the load order; mods others depend on, such as CF, belong
  at the top. Drag a mod by its handle to move it, or focus the handle and use the up and down
  arrow keys. While the server runs, **Revert order** puts back the order of the last start; mods in
  their old order need no restart.
- A Workshop link or ID adds one mod; a collection link adds every DayZ mod in it, in the
  collection's order. Items that are not DayZ items are dropped.
- The folder name (`@<folder name>` on the server) comes from the title. When two mods would get
  the same folder, the second gets its Workshop ID appended.
- A new mod is downloaded at the next start and plans no restart. A removed mod's `@` folder is
  deleted at the next start. How updates work: [Updates](server.md#updates).

### Steam Web API key

With a key set (see [Getting started](getting-started.md#setup-wizard)) the Mods page can search the
Workshop, and each mod records the Workshop items it requires:

- Adding a mod also adds the mods it requires that are not in a list yet, in front of it.
- A mod that loads before a mod it requires, or requires one that is missing, shows a **Load
  order** badge; the config check reports the same.

Without a key, add required mods by hand.

## Game settings

- **Mission**: a folder inside `mpmissions/`.
- **serverDZ.cfg**: the entries as text, one `key = value;` per line. The manager writes
  `hostname`, `password`, `passwordAdmin`, `maxPlayers`, `steamQueryPort` and the mission itself,
  from the instance settings, the accounts and the Mission field, so these cannot be set here. Comments, an entry set twice (also in different
  case) and line breaks in a value are refused; so is a mod listed twice or two mods with the same
  folder name. A `content.yaml` edited by hand or brought by a config package is held to the same
  rules when it is read. The logging entries also have switches, see [Logging](server.md#logging).
- **Server FPS limit** (launch argument `-limitFPS=<n>`, 1 to 200, default 200, empty for none):
  a ceiling for the server's frame rate. Without it an empty server renders thousands of frames
  per second and keeps one to two CPU cores busy. Under load a server runs far below 200, so the
  default costs players nothing. It takes effect at the next start.
- A hand edit that breaks `instance.yaml` or `content.yaml` (YAML syntax, a value out of range, or
  one of the rules above) does not stop the server or the schedule: they go on with the file's last
  valid version, and the manager log says so once, naming the file, the key and the problem. The
  Config pages name the problem until the file is fixed, and a save based on the version they
  showed before is refused. Importing a [config package](backups-and-config-packages.md#import)
  replaces an invalid `content.yaml` with the package's. A manager that starts while a file is
  invalid has no valid version to go on with: it answers with the problem instead of the config
  until the file is fixed by hand.
- Name, max players, join password and **Start automatically** (start the installed server when the
  manager comes up and finds it stopped) are instance settings, not content, see
  [Architecture](architecture.md#instance-and-content).

## Config files

Config → Files shows the current mission folder (`mpmissions/<mission>/`) and `profiles/` as one
tree with the real file names. **The files on the server are the only truth**: the manager reads,
writes and deletes them in place and keeps no copy. Mods write to the same files at runtime
(upgraded settings, trader stock, roles given in game), so edit files a mod writes itself while the
server is stopped; the mod may overwrite them while it runs or when it shuts down.

- Not shown: the world folders `storage_*`, logs and dumps (`.log`, `.RPT`, `.ADM`, `.mdmp`) and
  other mission folders. Only files up to 6 MB with one of the extensions `.xml`, `.json`, `.c`,
  `.cfg`, `.txt`, `.yaml`, `.yml`, `.ini`, `.csv`, `.md` and `.map` can be opened.
- **Download** in the editor's header saves the file as it is on the server. Useful for files too large for the editor. Unsaved text in the editor is not included.
- XML or JSON that is not well-formed is refused with the line and the problem. **Save anyway**
  exists because some mods read files that strict parsers reject.
- A save never replaces a version the editor has not shown: when the file changed on the server
  since it was opened (a mod, another person), the save is refused and the editor offers to reload
  or compare. **New file** never replaces an existing one.
- The open file is part of the address (`#/config/files?path=<file>`): a link opens it, and the
  browser's Back and Forward step through the files opened. Leaving a file with unsaved changes
  asks first, whichever way: another file, another page, Back, Forward or closing the tab.
- Native code and scripts (`.so`, `.dll`, `.exe` and the like) are never configuration: they are
  not shown, exported or imported.
- **Game updates**: SteamCMD would replace the files of a mission Steam ships, such as
  `dayzOffline.chernarusplus`. While it installs or updates the game, the mission folder is set
  aside (`server/mpmissions.aside/`) and put back afterwards in place of whatever the update
  delivered. If the manager stops in between, it puts the folder back when it comes up. On a first
  install the delivered mission is used. Mission files cannot be changed during the update.

## Economy files

Mods bring their own loot, event and spawnable-type tables. Instead of pasting them into
`db/types.xml`, the manager keeps them as separate files that `cfgeconomycore.xml` registers.
**An economy file belongs either to a mod and lies in the mission folder `mods/<folder name>/`, or
to no mod and lies in `misc/`.** `cfgeconomycore.xml` is the only truth for which files the game
loads; the manager edits only its `<ce>` blocks and keeps no state of its own. A folder belongs to
a mod by its name alone. Everything else in that file stays byte for byte, commented-out blocks
included. While it has a `<ce>` block the manager could not write back exactly as it is (other
attributes, single quotes, comments inside it), every change is refused with a message and nothing
is written: no file is added, moved or removed. Edit that file under Config files then.

Config → Economy shows one card per mod that has economy files or ships some, in load order, then
the **Misc** card. A filter at the top narrows every card to the files whose name matches. Mods with
neither are named in one line at the end.

- **A mod's card** lists its registered files with their status, kind (`types`, `spawnabletypes`,
  `events`, …) and number of entries. A file that exists is **Loaded**; one that does not is marked
  **File missing**. Then come what its Workshop download ships and the mission does not load yet:
  **Not loaded** with an **Add** button, or **Merge into `<file>` by hand** for files such as
  `cfgeventspawns.xml` that cannot be loaded separately. The header counts the files that need
  attention, in the warning colour, and has **Add
  files** to upload XML files from your computer into the mod's folder. The type is read from each
  file's root element.
- **Files the server does not use.** Some mods ship central economy files and tell you to edit
  their own JSON files instead. **Not used** on a shipped file hides it from the card's list and
  from the header's count; it deletes and changes nothing. At the bottom of the card, a button
  **▸ N not used** opens the hidden files, muted, with **Use again**. The mark is kept with the
  mod in `content.yaml`, so it goes with config packages, and needs no restart. A mod whose files
  are all marked keeps its card, with only that button.
- **Look before you add.** **View** on a shipped file shows its text, also for those to merge by
  hand, so you can copy the entries you need. The dialog says what the file is (loaded as a list of
  a kind, or to merge into a mission file), how many entries it has and how large it is, and
  names what would refuse it: invalid XML, no economy file, a name taken in the folder. **Add**
  there adds it when nothing refuses. **Add files** shows the chosen files the same way, one at a
  time, before any is added, and adds those that nothing refuses. Long files are shown cut off;
  adding takes the whole file. Nothing is written until you add.
- **A list of your own replaces the shipped ones.** Once a mod's folder loads a file of a kind
  that is not one of the download's files under its name, say your own `types` list built from
  several of the author's, the shipped files of that kind are listed last, muted, as **Replaced**,
  and no longer counted. A shipped file added as it is does not do this: the other shipped files
  stay **Not loaded**, as they may be the rest of a set.
- **The Misc card** lists the files of `misc/`, has **Add files** for it, and shows the vanilla
  check (below). Every other folder `cfgeconomycore.xml` registers, for instance one a mission
  brings, appears in it as **Not sorted**, with **Move to Misc** and **Move to mod …**: its files
  move into that folder with their order and types, and the old folder and its `<ce>` block are
  removed. Nothing moves when a file of the same name is already there.
- A file is never added in place of one of the same name in that folder, registered or not, also
  when only upper and lower case differ: it may hold the server's own values. Edit that file under
  Config files, or remove it first.
- Removing a file deletes it and its registration.

### Vanilla items

The Misc card compares the mission with the stock missions SteamCMD installs with the server
(Chernarus, Livonia, Sakhal, Nasdara, except the instance's own), so it always matches the installed
game version. It shows how many loot types the mission lacks (click to list them) and adds them as
a new file in `misc/`, named by the date (`vanilla_types_<date>.xml`, a second one that day
`vanilla_types_<date>_2.xml`). The stock tables contain entries the game itself ignores; comment
those out, and the comparison treats them as left out on purpose.

### Loot editor

Config → Loot edits the loot types (`<type name="...">`) of `db/types.xml` and of every `types` file
`cfgeconomycore.xml` registers: nominal, minimum, lifetime, restock, quantity, cost, the six flags,
category, usage, value and tag. Pick a file, search, filter by category or usage, change numbers
in the table and open a row for the rest; **Save** writes all pending changes at once. The names
offered for category, usage, value and tag are those `cfglimitsdefinition.xml` defines.

A save changes only the types that were edited, added or removed. Comments, the order, the
indentation and every other type stay as they are; inside an edited type, elements the editor does
not know (for example `<usage user="…"/>`) are kept. A number left empty is left out of the file,
and the game then uses its default. When two types of a file have one name, the game uses the last
one, and so does the editor; it warns about the names. When the file
changed on the server since it was opened, nothing is saved at first: the table shows the file as it
is now with your changes on top, and saving again writes them. Like every file change, a save marks
the server as needing a restart.

## Config check

The config check reads the config files as the server will run with them and reports; it never
changes a file and never stops a start. It runs at every start (its result also goes to the
manager log) and on request from the Activity card. Its findings only say something about files
at rest: while the server is not installed, or an operation runs (a start with its updates, a
backup, restore, wipe or import), the card shows that instead of findings, and checks again once
the operation is done. It reports:

- XML and JSON that is not well-formed, in the mission and in `profiles/`.
- A missing mission folder, or a mission without `cfgeconomycore.xml`.
- Registered economy files that do not exist in exactly that spelling (Linux is case-sensitive),
  or whose content does not match the type they are registered as.
- Loot types defined more than once; the game uses the definition it loads last.
- Usage, value, category, tag and user flags that `cfglimitsdefinition.xml` or
  `cfglimitsdefinitionuser.xml` do not define; the game ignores them.
- A shutdown message in `db/messages.xml`, which would stop the server next to the planned
  restarts.
- Economy debug logs set to `true` in the `<defaults>` of `cfgeconomycore.xml` (`log_ce_loop`,
  `log_ce_dynamicevent`, `log_ce_vehicle`, `log_ce_lootspawn`, `log_ce_lootcleanup`,
  `log_ce_lootrespawn`, `log_ce_statistics`, `log_ce_zombie`, `log_ce_animal`,
  `log_storageinfo`); they fill the server log quickly. `log_hivewarning` and
  `log_missionfilewarning` are warnings, on by default, and not reported.
- Mods that load before a mod they require, or require one that is not in the mod list.
