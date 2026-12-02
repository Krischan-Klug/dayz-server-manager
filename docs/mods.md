# Mods

The Mods page holds the server's Steam Workshop mods in their load order. This page covers adding,
ordering and removing mods, the Workshop search, required mods and how mods are updated. A mod's
loot and event tables are handled under Config → Economy, see
[Config files and economy](config-files-and-economy.md#economy-files).

## Two lists

- **Client + Server**: mods every player needs as well. The server loads them with `-mod`.
- **Server only**: mods only the server runs, loaded with `-servermod`.

The order of each list is the load order, from top to bottom; the server-only mods load after the
others. Move a mod with the arrow buttons. Mods that other mods depend on, such as CF, belong at
the top.

## Add a mod

Paste a Steam Workshop link or ID into the field under a list and press **Add**. A link to a
collection adds every DayZ mod in it, in the collection's order.

The manager looks the items up through Steam's public Workshop API, drops anything that is not a
DayZ item and derives each folder name from the title (`@<folder name>` on the server). When two
mods would get the same folder, the second one gets its Workshop ID appended.

Changes to the mod lists take effect with the next start. A newly added mod is downloaded then;
it does not plan a restart on its own.

## Workshop search

With a Steam Web API key set (Config → Accounts), the **Steam Workshop** card on the Mods page
searches the DayZ Workshop. **Add** puts a result into the Client + Server list; results already in
a list are marked "In the list". Without a key the card links to Config → Accounts.

## Required mods

With a Steam Web API key set, each mod records the Workshop items it requires:

- Adding a mod also adds the mods it requires that are not in a list yet, in front of it.
- A mod that loads before a mod it requires, or requires one that is not in the list, shows a
  **Load order** badge with the reason.
- The [config check](config-files-and-economy.md#config-check) on the Overview reports the same.

Without a key, mods are added without their requirements; add those by hand.

## Updates

Each mod shows **Update available** when the Workshop has a newer version than the one
installed, and **Not downloaded** until its first download. The help next to the badge gives the
date of the installed version. Mod updates follow Config → Updates and are downloaded while the
server runs, before their restart, see [Configuration](configuration.md#updates).

## Remove a mod

**Remove** takes the mod off the list. At the next start its `@` folder is removed from the server
folder.

## What the manager does with a mod

At every start, each mod is mirrored into the server folder with every path in lowercase, since
the Linux server cannot resolve mixed-case mod files, and its `.bikey` signing keys are copied to
`keys/`. See [Architecture](architecture.md#what-a-start-does).
