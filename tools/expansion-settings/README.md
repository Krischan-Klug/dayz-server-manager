# Expansion settings catalogue

`extract.mjs` reads DayZ Expansion's script PBOs and writes `src/modules/expansion/catalog.json`: every
settings file Expansion writes, with each key's JSON path, type, enum, default value and the file's settings
version. The catalogue holds key names, types and short default values only; Expansion's code and its own
prose (book rules, descriptions) are not copied. `verify.mjs` checks the catalogue against real settings files.

Plain Node 24 ES modules, no dependencies, outside the TypeScript project (`tsconfig.json` includes only
`src/`). Run after an Expansion update and commit the regenerated `catalog.json`.

## Run

Copy the script PBOs of the bundle out of a server (read-only; the extractor only reads `.c` files inside
PBOs, and all settings classes live in the bundle, DayZ-Expansion-Licensed holds assets only):

```sh
mkdir -p /tmp/exp/bundle
docker compose exec -T manager sh -c 'cd /data/server/@dayz-expansion-bundle && tar -cf - mod.cpp $(ls addons/*scripts.pbo addons/0_*_preload.pbo)' | tar -xf - -C /tmp/exp/bundle

node tools/expansion-settings/extract.mjs /tmp/exp/bundle            # [more mod folders] [--out file] [--game 1.30]
```

A mod folder holds `addons/` and `mod.cpp` (the version is read from there). The output is deterministic: the
same PBOs give the same bytes, in any argument order.

Check against the files of a running instance (prints key paths only, never values):

```sh
docker compose exec -T manager sh -c 'cd /data/server/profiles && tar -cf - ExpansionMod/Settings' | tar -xf - -C /tmp/exp/profiles
docker compose exec -T manager sh -c 'cd /data/server/mpmissions/<mission> && tar -cf - expansion/settings' | tar -xf - -C /tmp/exp/mission
node tools/expansion-settings/verify.mjs --profiles /tmp/exp/profiles --mission /tmp/exp/mission
```

## Catalogue

```jsonc
{
  "expansion": { "version": "1.9.87", "game": "1.30" },
  "files": [{
    "root": "profiles",                       // or "mission": path is relative to profiles/ or the mission folder
    "path": "ExpansionMod/Settings/ChatSettings.json",
    "class": "ExpansionChatSettings",
    "version": 4,                             // the class's VERSION, written as m_Version
    "fields": [                               // in the order Expansion writes them, containers before contents
      { "path": "EnableGlobalChat", "type": "bool", "kind": "bool", "default": true },
      { "path": "ChatColors", "type": "ExpansionChatColors", "kind": "object" },
      { "path": "ChatColors.SystemChatColor", "type": "string", "kind": "string", "default": "EB45EBFF", "color": "hex-rrggbbaa" }
    ]
  }],
  "enums": { "ExpansionVehicleNetworkMode": { "kind": "enum", "values": { "SERVER": 0, "CLIENT": 1, "COUNT": 2 } } }
}
```

- `path`: `a.b` for a nested object, `a[]` for the elements of an array, `a{}` for the values of a map.
- `kind`: `bool`, `int`, `float`, `string`, `vector` (`[x, y, z]`), `object`, `array`, `map`. Arrays and maps
  also carry `element` / `key` and `value`.
- `default`: the value after the class's constructor and `Defaults()`. Below `[]` or `{}` the default is
  that of a new element (`defaultIsForNewElement`). `defaultUncertain`: the defaults depend on something the
  extractor cannot decide (the map's name, loops, game calls), so the value may differ on a server.
  `defaultOmitted`: the default contains longer text of Expansion's and is left out.
- `enum`: the int holds a value of that enum (from its declared type, `Field = Enum.X` in the defaults, or the
  one enum the scripts compare it with). `kind: "constants"` marks a class of `static const int` values.
- `color`: `hex-rrggbbaa` (string colors) or `argb-int` (signed 32-bit ARGB).
- `boolLike`: an int the scripts only use as a switch (heuristic: used as a condition, compared with 0/1 at
  most, default 0 or 1).
- `sameAs`: a recursive structure; the elements look like the level at that path.
- `requires`: the field only exists when another mod's preprocessor symbol is defined.

How Enforce writes JSON, seen in the real files: `bool` is written as `0`/`1`, a `null` object reference as
`{}`; every field of the class and its bases is written except `[NonSerialized()]` and `static` ones.

## How it works

- `pbo.mjs` reads PBO headers and the selected entries (LZSS-compressed entries are unpacked).
- `enforce.mjs` tokenizes Enforce Script, applies `#ifdef`/`#define` in load order (preload PBOs first, then
  script layers) and parses classes, fields, methods, enums, typedefs and constants. Defined from the start:
  `SERVER` and `DAYZ_1_0` … `DAYZ_1_<game minor>`. Debug symbols count as off.
- `model.mjs` merges `modded class` parts and resolves types (a class extending `array<…>` is an array).
  Vanilla typedefs such as `TStringArray` are built in; the game's own scripts are not read.
- `interpret.mjs` runs constructors and `Defaults()` on a small subset of Enforce (assignments, `new`,
  literals, constants, enums, array/map calls, the class's own methods). Anything else is skipped and marks
  the fields it would touch as uncertain. A few game constants (`COLOR_*`) and helpers (`ARGB`,
  `ExpansionColor.ARGBToHex`, `EnScript.SetClassVar`) are built in.
- A settings class is a subclass of `ExpansionSettingBase` that saves itself with
  `ExpansionJsonFileParser<Class>.Save(path, this)`; the path constant gives `root` and `path`.
