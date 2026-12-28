// API contract shared between the manager backend and the UI.
import type { EventType } from './events.js';
import type { ModuleId } from './modules.js';
import type { Role } from './roles.js';
import type { CfgValue } from './settings.js';

// The config: the plain types. The schemas in src/config/schema.ts validate them.

/**
 * Settings of this one installation, kept in `instance.yaml`. They stay local and are never part
 * of a config package: a dev and a production instance differ here on purpose.
 */
export interface InstanceConfig {
  /** Server name in the browser (hostname) */
  name: string;
  maxPlayers: number;
  /** Password to join, empty for a public server */
  password: string;
  autoStart: boolean;
  launchArgs: string[];
  /** Logs and dumps of this many server starts are kept, per kind of file */
  keepLogs: number;
  restart: {
    /** Local times, HH:MM */
    times: string[];
    warnMinutes: number[];
    /** In-game warning; `{minutes}` and `{reason}` are replaced */
    message: string;
  };
  updates: {
    /** How often to ask Steam for game and mod updates */
    checkMinutes: number;
    /** Install game updates on every start and plan a restart when one is released */
    game: boolean;
    /** The same for mod updates */
    mods: boolean;
    /** Countdown of a restart planned for an update */
    restartDelayMinutes: number;
  };
  messages: {
    /** Sent to each player who joins, empty for none; `{name}` is replaced */
    welcome: string;
    /** Sent to everyone, counted from the server start */
    recurring: { text: string; everyMinutes: number; enabled: boolean }[];
  };
  backup: {
    /** Create a backup on every planned restart */
    onRestart: boolean;
    /** Automatic backups to keep; manual and uploaded ones stay until deleted */
    keep: number;
  };
}

/** A Workshop mod of the content. */
export interface ModRef {
  /** Steam Workshop id */
  id: string;
  /** Folder name on the server, becomes `@name` */
  name: string;
  /** Workshop title, stored so the UI does not need to ask Steam */
  title?: string;
  /** Workshop ids of the items this mod requires */
  requires?: string[];
  /** Economy files of the mod's Workshop download the server does not use: the Economy page hides them. Paths inside the download. */
  unusedEconomyFiles?: string[];
}

/**
 * What the server is, kept in `content.yaml`: mission, mods and gameplay settings. Config packages
 * carry it, with the mission folder and profiles/, from one instance to another.
 */
export interface ContentConfig {
  /** Mission folder inside mpmissions/, e.g. dayzOffline.chernarusplus */
  mission: string;
  mods: ModRef[];
  serverMods: ModRef[];
  /** serverDZ.cfg entries, passed through as they are */
  settings: Record<string, CfgValue>;
}

export interface ServerConfig {
  instance: InstanceConfig;
  content: ContentConfig;
}

/** The config with the revision of each of its two files. */
export interface ConfigState extends ServerConfig {
  revisions: { instance: string; content: string };
}

/**
 * A save of one config file. `revision` is the one the change is based on; when the file changed
 * since, the save is refused with 409 and `stale: true`.
 */
export interface InstanceSave {
  revision: string;
  instance: InstanceConfig;
}

export interface ContentSave {
  revision: string;
  content: ContentConfig;
}

/** Kicks the player in a slot, only while that slot still holds the player with this GUID. */
export interface KickRequest {
  guid: string;
  reason: string;
}

/** A message to the player in a slot, only while that slot still holds the player with this GUID. */
export interface TellRequest {
  guid: string;
  message: string;
}

/** What the known players are ordered by, the greatest first. */
export const KNOWN_SORTS = ['lastSeen', 'sessions', 'playtime'] as const;
export type KnownSort = (typeof KNOWN_SORTS)[number];

/** A player who has been on the server, kept in `players.json`. */
export interface KnownPlayer {
  /** BattlEye GUID */
  guid: string;
  /** The name last used */
  name: string;
  /** Every name used, oldest first */
  names: string[];
  /** The last join or leave */
  lastSeen: string;
  /** How often the player joined */
  sessions: number;
  /** Total time connected, from join to leave, in milliseconds; a session still going counts up to now */
  playtimeMs: number;
}

/** An entry of BattlEye's ban list. */
export interface Ban {
  /** BattlEye's number of the entry; it changes when an earlier one is removed */
  index: number;
  kind: 'guid' | 'ip';
  /** The GUID or the IP address */
  id: string;
  /** Null for a permanent ban */
  minutesLeft: number | null;
  reason: string;
  /** The known player of a GUID ban */
  name: string | null;
}

/** Bans a player by BattlEye GUID or Steam64 ID. A player who is online is kicked at once. */
export interface BanRequest {
  player: string;
  /** 0 bans permanently */
  minutes: number;
  reason: string;
}

/** An entry of `whitelist.txt`. */
export interface WhitelistEntry {
  /** The 44-character player ID */
  id: string;
  note: string;
  /** Known when the entry was added by Steam64 ID through the manager */
  steam64: string | null;
}

/** `whitelist.txt` and whether only the players on it can join (`enableWhitelist` of serverDZ.cfg). */
export interface Whitelist {
  enabled: boolean;
  entries: WhitelistEntry[];
}

/** A whitelist entry to save: `id` is a 44-character player ID or a Steam64 ID. */
export interface WhitelistInput {
  id: string;
  note: string;
}

export const WIPE_SCOPES = ['all', 'world', 'players'] as const;
/** `all`: the whole world state; `world`: everything but the characters; `players`: the characters only. */
export type WipeScope = (typeof WIPE_SCOPES)[number];

/** A user of the manager as the session names it. */
export interface SessionUser {
  name: string;
  role: Role;
  /** The owner whose password is UI_PASSWORD: not stored, not editable in the UI */
  builtIn: boolean;
}

export interface Session {
  /** Null when not signed in */
  user: SessionUser | null;
  /** The setup wizard has not been finished yet */
  setupRequired: boolean;
  /** UI_PASSWORD is set, so the built-in owner signs in before the setup wizard */
  builtInOwner: boolean;
  /** The manager's version */
  version: string;
}

export interface LoginRequest {
  name: string;
  password: string;
}

/** A user as the Users section lists it. */
export interface User extends SessionUser {
  /** Null for the built-in owner */
  createdAt: string | null;
  lastLogin: string | null;
}

export interface NewUser {
  name: string;
  role: Role;
  password: string;
}

/** A change to a user by an owner; it ends that user's sessions. */
export interface UserUpdate {
  role?: Role;
  password?: string;
}

/** The signed-in user's own new password. */
export interface PasswordChange {
  current: string;
  next: string;
}

/** What the setup wizard needs to know before it starts. */
export interface SetupInfo {
  /** The setup is open to anyone, so it needs the setup code from the manager log */
  codeRequired: boolean;
  serverInstalled: boolean;
  /** False until the first Steam login check installs it */
  steamcmdInstalled: boolean;
}

/** Where the Steam login check that runs is, null without one or before its first step. */
export interface SteamCheck {
  progress: Progress | null;
}

/** Everything the wizard asks for, saved in one request. Empty strings mean "not set". */
export interface SetupRequest {
  /** The setup code from the manager log, while `SetupInfo.codeRequired` */
  code?: string;
  /** The first owner; required unless the built-in owner exists */
  owner?: { name: string; password: string };
  steamUsername: string;
  steamPassword: string;
  steamApiKey: string;
}

/** The stored accounts as the UI sees them: secrets only as set / not set. */
export interface Accounts {
  steamUsername: string;
  steamPassword: boolean;
  steamApiKey: boolean;
  adminPassword: boolean;
}

/** A change to the accounts; left-out fields stay as they are, an empty key or admin password removes it. */
export interface AccountsUpdate {
  /** `guardCode`: the Steam Guard code of the e-mail Steam sent or the authenticator app, for an account that has Steam Guard on; it is used for the check and never saved */
  steam?: { username: string; password: string; guardCode?: string };
  steamApiKey?: string;
  adminPassword?: string;
}

/** `starting` lasts until RCon answers, which is when players can join. */
export type ServerState = 'stopped' | 'updating' | 'starting' | 'running' | 'stopping';
/** What a state is called, in the UI and in hook messages. */
export const STATE_LABELS: Record<ServerState, string> = {
  stopped: 'Stopped',
  updating: 'Updating',
  starting: 'Starting',
  running: 'Running',
  stopping: 'Stopping',
};
export const SERVER_ACTIONS = ['start', 'stop', 'restart'] as const;
export type ServerAction = (typeof SERVER_ACTIONS)[number];
export type LogSource = 'manager' | 'steam' | 'server';

/** A player online, with the BattlEye GUID. */
export interface Player {
  /** BattlEye's slot number; reused once the player leaves */
  slot: number;
  name: string;
  guid: string;
  ping: number;
  lobby: boolean;
  /** When the manager saw the player join, or first saw the player online */
  since: string;
}

export interface LogEntry {
  id: number;
  at: string;
  source: LogSource;
  text: string;
}

export const LOG_KINDS = ['rpt', 'adm', 'script', 'crash', 'error'] as const;
/** `rpt` server log, `adm` admin log, `script` script log, `crash` crash log, `error` the error log in the server folder */
export type LogKind = (typeof LOG_KINDS)[number];

/** A log file the game wrote. */
export interface LogFile {
  name: string;
  kind: LogKind;
  size: number;
  modified: string;
  /** Written by the run of the server that is up now */
  current: boolean;
}

/** Whole lines of a log file: the bytes from `start` to `end`. */
export interface LogChunk {
  lines: string[];
  /** Byte offset of the first line; 0 at the beginning of the file */
  start: number;
  end: number;
  /** The file's size when it was read */
  size: number;
}

export interface LogSearch {
  /** Line numbers count from 1 */
  hits: { line: number; text: string }[];
  /** More lines matched than are listed */
  truncated: boolean;
}

/** One run of the game in Players → Chat: its admin log. */
export interface ChatRun {
  /** The admin log, `*.ADM` in profiles/ */
  name: string;
  /** When the run started, in the game's local time (`YYYY-MM-DDTHH:MM:SS`), from the log's first line; null without it */
  started: string | null;
  /** Written by the run of the server that is up now */
  current: boolean;
}

/** A chat message from the admin log, without the player's ID. */
export interface ChatMessage {
  /** The game's local time: `YYYY-MM-DDTHH:MM:SS`, or `HH:MM:SS` in a log that names no date */
  at: string;
  /** The channel, for messages a module reads (e.g. Expansion's "Global"); the game's own chat has none */
  channel?: string;
  /** The module whose format the line has */
  module?: ModuleId;
  name: string;
  text: string;
}

/** The chat of one run, oldest first. */
export interface ChatLog {
  messages: ChatMessage[];
  /** There were more messages than are listed: the earliest are left out */
  truncated: boolean;
}

export const METRIC_RANGES = ['1h', '24h', '7d'] as const;
export type MetricRange = (typeof METRIC_RANGES)[number];

/** The server at one time. Null where nothing was measured, e.g. while the server was stopped. */
export interface MetricSample {
  at: string;
  players: number | null;
  /** Percent of one core, may exceed 100 */
  cpu: number | null;
  /** Resident bytes */
  memory: number | null;
}

/** Space on the data volume, in bytes. */
export interface DiskSpace {
  free: number;
  total: number;
  /** 90 % or more used */
  low: boolean;
}

export interface Metrics {
  /** Oldest first, one per time bucket of the range */
  samples: MetricSample[];
  disk: DiskSpace;
  /** What the game may use: the server container's memory limit, else the machine's memory */
  memoryTotal: number | null;
}

/** A Workshop item by id and title. */
export interface WorkshopRef {
  id: string;
  title: string;
}

/** Why a restart is planned. */
export type RestartReason =
  | { kind: 'schedule' }
  | { kind: 'manual' }
  | { kind: 'game'; build: string }
  | { kind: 'mods'; mods: WorkshopRef[] };

/** The one restart that is planned next. */
export interface RestartPlan {
  at: string;
  reasons: RestartReason[];
}

/** What the game answered to an RCon command. */
export interface RconAnswer {
  response: string;
}

export interface GameUpdate {
  /** Build of the installed server, null while it is not installed */
  installed: string | null;
  latest: string | null;
  /** A newer build than the installed one exists; never for a server that is not installed, whose installation is no update */
  available: boolean;
  /** Why an available update is not planned on its own: it failed to install, or a cancelled restart skipped it */
  held: string | null;
}

export interface ModUpdate extends WorkshopRef {
  /** Workshop update time of the downloaded version, null when not downloaded */
  installedAt: string | null;
  latestAt: string | null;
  /** The running game does not run the latest version yet */
  available: boolean;
  /** The latest version is downloaded; the next start loads it */
  downloaded: boolean;
  held: string | null;
}

export interface UpdateState {
  checkedAt: string | null;
  checking: boolean;
  /** Mod updates are being downloaded ahead of their restart */
  downloading: boolean;
  /** What went wrong in the last check */
  error: string | null;
  game: GameUpdate;
  mods: ModUpdate[];
}

/** Where a running operation is right now. Only what is known is set: a bar is never made up. */
export interface Progress {
  /** What is being done, e.g. "Mod 4 of 14: CF" */
  step: string;
  /** The item of a series that is being worked on, counted from 1 */
  series?: { index: number; count: number };
  /** 0 to 100, of the step, or of the item when there is a series */
  percent?: number;
  /** Where SteamCMD reports them */
  bytes?: { done: number; total: number };
}

/** The mods a start of the server reads, in load order. */
export type StartedMods = Record<'mods' | 'serverMods', Pick<ModRef, 'id' | 'name'>[]>;

export interface Status {
  /** Server name, player limit and mission from the config, for those who may not read the config */
  name: string;
  maxPlayers: number;
  mission: string;
  /** The manager's time zone (IANA name, e.g. "Europe/Berlin"), in which messages to players give times */
  timeZone: string;
  /** The mod modules whose mod is in the mod list, see `src/shared/modules.ts` */
  modules: ModuleId[];
  state: ServerState;
  /** What runs while busy or starting, in one sentence, null when idle */
  operation: string | null;
  /** Where `operation` is right now, null when it does not say or nothing runs */
  progress: Progress | null;
  busy: boolean;
  installed: boolean;
  steamConfigured: boolean;
  /** Whether the server container, which runs the game process, answers */
  runnerConnected: boolean;
  rconConnected: boolean;
  /**
   * Since when a running server has not answered RCon, after it had answered in this run; null
   * while it answers. Set once the answer has been missing for a minute.
   */
  unresponsiveSince: string | null;
  startedAt: string | null;
  lastError: string | null;
  /** Something was changed while the server was up that only the next start applies */
  restartNeeded: boolean;
  /** The mod lists the running server started with; null while it is down */
  startedMods: StartedMods | null;
  players: Player[];
  restart: RestartPlan | null;
  updates: UpdateState;
}

/** A Steam Workshop mod, resolved from a Workshop link or id. */
export interface WorkshopItem extends WorkshopRef {
  /** Suggested mod folder name, derived from the title */
  name: string;
  /** Workshop items it requires, empty without a Steam Web API key */
  requires: WorkshopRef[];
}

interface WorkshopSearchItem extends WorkshopRef {
  previewUrl: string | null;
  /** Bytes */
  fileSize: number;
  updatedAt: string;
  subscriptions: number;
}

/** What a Workshop link or id stands for: one mod, or the mods of a collection. */
export interface ResolvedMods {
  items: WorkshopItem[];
}

export interface WorkshopSearch {
  /** False without a Steam Web API key; the list is empty then */
  configured: boolean;
  total: number;
  items: WorkshopSearchItem[];
}

/** Something that happened to the server. */
export interface ServerEvent {
  at: string;
  type: EventType;
  text: string;
  /** The user whose request caused it; missing for the manager's own work */
  by?: string;
  /** Of a crash: the file name of its crash report, while that report is kept */
  report?: string;
}

/**
 * Structured fields of an event for hooks, such as the player's name and GUID, and `by`, the user
 * whose request caused it. Never an IP address.
 */
export type EventData = Record<string, string | number | string[]>;

/** A file of the server's configuration, path relative to the server folder. */
export interface ConfigFile {
  path: string;
  size: number;
  editable: boolean;
}

/** A text file as the editor loads it. */
export interface FileText {
  content: string;
  /** Changes with every change of the file */
  revision: string;
}

/** The answer to saving a text file: the revision it has now. */
export interface FileSaved {
  revision: string;
}

/** A mod as archives record it. */
export interface ModInfo {
  id: string;
  name: string;
  title: string;
}

/** Where an archive comes from: the instance and what it ran at the time. */
export interface Origin {
  instance: string;
  mission: string;
  /** Installed server build, null when not installed */
  gameBuild: string | null;
  /** Mods, then server mods, in load order */
  mods: ModInfo[];
}

export const BACKUP_PARTS = ['world', 'profiles', 'access'] as const;
/** `world`: the mission's storage_* folders; `profiles`: mod data; `access`: ban, whitelist and priority lists. */
export type BackupPart = (typeof BACKUP_PARTS)[number];
export const BACKUP_REASONS = ['restart', 'manual', 'before-restore', 'before-wipe', 'upload'] as const;
export type BackupReason = (typeof BACKUP_REASONS)[number];

/** `backup.json`, the first entry of a world backup. */
export interface BackupManifest extends Origin {
  format: 1;
  createdAt: string;
  reason: BackupReason;
  /**
   * The game had last ended on its own before the backup; false after a kill or a crash signal,
   * when the world in it may be incomplete.
   */
  cleanStop: boolean;
  /** What the archive contains */
  parts: BackupPart[];
}

/** `manifest.json`, the first entry of a config package. */
export interface PackageManifest extends Origin {
  format: 1;
  createdAt: string;
  label: string;
  /** Made by the manager before an import and pruned with the oldest; packages a person made stay. */
  automatic: boolean;
  managerVersion: string;
}

/** A world backup or a config package. `manifest` is null for an archive without a valid one. */
export interface Archive<M> {
  name: string;
  size: number;
  /** From the manifest, else the file's modification time */
  createdAt: string;
  manifest: M | null;
}

export type Backup = Archive<BackupManifest>;
export type ConfigPackage = Archive<PackageManifest>;

export interface RestoreRequest {
  parts: BackupPart[];
}

/** How a list of mods changes. */
export interface ModListChange {
  added: ModInfo[];
  removed: ModInfo[];
  /** Mods in both lists load in another order */
  reordered: boolean;
}

/** A serverDZ.cfg entry that changes; null where it is missing. */
export interface SettingChange {
  key: string;
  from: CfgValue | null;
  to: CfgValue | null;
}

/** A file that importing the staged config package would add, change or remove. */
export interface FileChange {
  /** Relative to the server folder */
  path: string;
  kind: 'added' | 'changed' | 'removed';
}

/** What importing the staged config package would change. */
export interface PackagePreview {
  manifest: PackageManifest;
  /** The installed server build, to compare with the package's */
  installedBuild: string | null;
  /** Set when the mission changes; `sameMap` when both are on the same map */
  mission: { from: string; to: string; sameMap: boolean } | null;
  mods: ModListChange;
  serverMods: ModListChange;
  settings: SettingChange[];
  /**
   * What changes in the package's mission folder and in profiles/, sorted by path. An import takes
   * the ones it names. profiles/ files are never removed.
   */
  files: FileChange[];
  /**
   * The top-level names of a mission folder that are the game's own (`db`, `init.c`, …), as the
   * installed stock missions have them; the rest of a mission came with mods or by hand. Empty
   * before the game is installed.
   */
  gameFiles: string[];
}

/** The package staged for import, null when there is none. */
export interface StagedPackage {
  preview: PackagePreview | null;
}

/** What to take over when the staged package is imported. */
export interface ImportRequest {
  /** The changes to make, by path: of those the preview lists. The others keep this server's version. */
  files: string[];
  /** On a mission change on the same map: move the storage_* folders to the new mission */
  keepWorld: boolean;
}

/** Current and package version of a changed text file. */
export interface FileComparison {
  current: string;
  package: string;
}

/** A problem found in the config files. */
export interface Finding {
  severity: 'error' | 'warning';
  message: string;
  file?: string;
  line?: number;
  /** The names the message applies to */
  items?: string[];
}

/**
 * The config check. Its findings only say something about files at rest, so there are none while
 * the server is not installed (no mission yet) or an operation runs (an update sets the mission
 * folder aside, a restore or an import replaces files).
 */
export type ConfigCheck = { state: 'checked'; findings: Finding[] } | { state: 'not-installed' | 'busy' };

/**
 * An economy file in a mod's Workshop download that is not added yet: either the type it can be
 * loaded as, or the mission file its entries must be merged into by hand.
 */
export type ShippedFile = {
  /** Path inside the mod's download */
  path: string;
  /** Marked as not used on this server: hidden from the list unless asked for */
  unused: boolean;
} & (
  | {
      type: string;
      /**
       * The mod's folder loads a list of this type that is the server's own, not one the download
       * ships: this file is then left out on purpose and needs no attention.
       */
      replaced: boolean;
      /** Number of entries, where the type has countable ones */
      entries: number | null;
    }
  | { mergeInto: string }
);

/** An extra economy file registered in cfgeconomycore.xml. */
export interface EconomyFile {
  name: string;
  type: string;
  /** Path relative to the server folder */
  path: string;
  exists: boolean;
  /** Number of entries, where the type has countable ones */
  entries: number | null;
}

/** A folder of economy files, relative to the mission, with the files registered in it in their order. */
export interface EconomyFolder {
  folder: string;
  files: EconomyFile[];
}

/** A mod of the mod list with its folder `mods/<name>` and what its Workshop download ships. */
export interface EconomyMod extends EconomyFolder {
  id: string;
  /** The mod's title, else its name */
  title: string;
  /** Files of the Workshop download that are not added; empty while it is not downloaded */
  shipped: ShippedFile[];
}

/**
 * The economy files by owner: a file belongs to a mod and lies in its folder, or to no mod and lies
 * in `misc`. Other folders cfgeconomycore.xml registers, as a mission may bring them, are `unsorted`.
 */
export interface EconomyOverview {
  /** Every mod of the mod list, in load order */
  mods: EconomyMod[];
  misc: EconomyFolder;
  /** In the order cfgeconomycore.xml registers them */
  unsorted: EconomyFolder[];
  vanilla: VanillaReport;
}

/**
 * An economy file as the viewer shows it before it is added to a folder: what it is, what is in
 * it, and why adding it would be refused. Nothing of it is written.
 */
export interface EconomyPreview {
  name: string;
  /** By its root element: loaded as a list of `type`, entries to merge into `mergeInto` by hand, or neither */
  kind: { type: string } | { mergeInto: string } | null;
  /** Number of entries, where the type has countable ones and the file is valid XML */
  entries: number | null;
  /** The message of the refusal an add would answer with, or null when it would work */
  refusal: string | null;
  /** Bytes of the whole file */
  size: number;
  /** The beginning of the file when it is long, see `truncated` */
  text: string;
  truncated: boolean;
}

export interface VanillaReport {
  /** Installed stock missions the comparison is based on, empty when there is none */
  references: string[];
  /** Their loot types that the mission does not define */
  missing: string[];
}

// --- Mod modules (see docs/mod-modules.md) ----------------------------------

/** Where a value lies in a JSON file: keys of objects and indexes of arrays, from the root of the file, a table row or an object field. */
export type ModPath = (string | number)[];
export type ModScalar = string | number | boolean;

/** A JSON file of a mod's settings, declared once per module under a short id that its fields name. */
export interface ModFileDeclaration {
  /** Relative to the server folder (`profiles/…`); with `mission`, relative to the current mission folder (`expansion/settings/…`) */
  path: string;
  mission?: boolean;
}

/**
 * A field does something only while the value at `path` of `file` (the field's own file without)
 * is one of `equals`; a switch's `true` and `1` count as the same. Otherwise it is shown muted with
 * `reason` and kept as it is.
 */
export interface ModCondition {
  file?: string;
  path: ModPath;
  equals: ModScalar[];
  /** Short, e.g. "Only with raiding by tools" */
  reason: string;
}

interface ModFieldBase {
  /** The id of the file; a section's field takes the section's without. Not set inside tables and objects. */
  file?: string;
  path: ModPath;
  label: string;
  help?: string;
  when?: ModCondition;
  /** Never shown or changed: a value only the mod sets, such as the version of its file. Declared, so it is not "not described" */
  hidden?: boolean;
  /** Set by the manager for a value of the file its declaration does not describe (or holds in another form), typed by the value */
  undescribed?: boolean;
}

/**
 * A setting of a mod's file and how it is edited. A switch keeps the file's form (`0`/`1` or
 * `true`/`false`); a colour is a hex string or an ARGB number; a list holds strings or numbers; an object groups the
 * fields of a nested object; a table is an array of objects, its columns relative to a row; `json`
 * edits any value as JSON text of the same type.
 */
export type ModField = ModFieldBase &
  (
    | { kind: 'switch' }
    /** Whole numbers when `step` is a whole number, any number without `step` */
    | { kind: 'number'; min?: number; max?: number; step?: number; unit?: string }
    | { kind: 'text'; maxLength?: number }
    | { kind: 'select'; options: { value: ModScalar; label: string }[] }
    /** A position or direction as the game writes vectors: `[x, height, z]` */
    | { kind: 'vector'; unit?: string }
    /** `rgba`: a string `RRGGBBAA`, as Expansion writes most colours; `argb`: a string `AARRGGBB`; `argb-int`: a signed 32-bit number ARGB */
    | { kind: 'color'; format: ModColorFormat }
    | { kind: 'list'; items: 'string' | 'number' }
    | { kind: 'object'; fields: ModField[] }
    /** A new row is `template`, else a copy of the last row */
    | { kind: 'table'; columns: ModField[]; template?: Record<string, unknown> }
    | { kind: 'json' }
  );
export type ModFieldKind = ModField['kind'];
export type ModColorFormat = 'rgba' | 'argb' | 'argb-int';

/** A group of fields under a small heading; its fields are in `file` unless they name another. */
export interface ModSettingsSection {
  title: string;
  help?: string;
  file?: string;
  fields: ModField[];
}

/** A topic of a module's settings: a page of its tab under Config → Mods. */
export interface ModSettingsPage {
  /** Unique in the module, part of the address */
  id: string;
  title: string;
  help?: string;
  /**
   * Declared: files the page shows whole, their values no field describes in a section "Other".
   * Read: every file the page shows a value of.
   */
  files?: string[];
  sections: ModSettingsSection[];
}

/** What a module declares: its files by id and its pages. */
export interface ModSettingsDeclaration {
  files: Record<string, ModFileDeclaration>;
  pages: ModSettingsPage[];
}

/** A file of a module's settings as read. */
export interface ModSettingsFile {
  id: string;
  /** Relative to the server folder, as Config → Files names it */
  path: string;
  /** `missing`: the mod has not written it yet; `invalid`: it holds no valid JSON (see `error`) */
  state: 'ok' | 'missing' | 'invalid';
  error?: string;
  /** What a save is based on */
  revision?: string;
  /** The parsed file */
  data?: unknown;
}

/**
 * A module's settings as read: its pages with the fields the files hold (each with its file),
 * completed by every value the declaration does not describe, and its files.
 */
export interface ModSettings {
  pages: ModSettingsPage[];
  files: ModSettingsFile[];
}

/** A new value of a field, by its file id and its path from the root of the file. */
export interface ModSettingsChange {
  file: string;
  path: ModPath;
  value: unknown;
}

/** A save of a module's settings: the changed fields, and the revision of each file they are based on, by file id. */
export interface ModSettingsSave {
  changes: ModSettingsChange[];
  revisions: Record<string, string>;
}

/** A player with a role of Community Online Tools beyond `everyone`. */
export interface CotAdmin {
  /** The name of the player's file: the Steam64 ID, or the game's player ID when COT made the file */
  id: string;
  steam64: string | null;
  /** From the known players, null when not seen */
  name: string | null;
  /** Without `everyone` */
  roles: string[];
}

export interface CotAdmins {
  admins: CotAdmin[];
  /** The roles there are, without `everyone` */
  roles: string[];
}

export interface CotAdminInput {
  steam64: string;
  roles: string[];
}

/** The six flags of a loot type. A missing attribute counts as off. */
export interface LootFlags {
  countInCargo: boolean;
  countInHoarder: boolean;
  countInMap: boolean;
  countInPlayer: boolean;
  crafted: boolean;
  deloot: boolean;
}

/**
 * One `<type name="...">` of a types file, as the editor works with it. A number the type does not
 * set, and flags or a category it does not have, are null; the game then uses its own defaults.
 * `usage`, `value` and `tag` keep the entries that name a flag; entries with a `user` attribute stay as they are in the file.
 */
export interface LootType {
  name: string;
  nominal: number | null;
  lifetime: number | null;
  restock: number | null;
  min: number | null;
  quantmin: number | null;
  quantmax: number | null;
  cost: number | null;
  flags: LootFlags | null;
  category: string | null;
  usage: string[];
  value: string[];
  tag: string[];
}

/** A types file of the mission: `db/types.xml` or one registered in cfgeconomycore.xml. */
export interface LootFile {
  /** Relative to the server folder, like `EconomyFile.path` */
  path: string;
  /** Relative to the mission, for display */
  name: string;
  /** Number of types that are not commented out */
  entries: number;
}

/** The names cfglimitsdefinition.xml defines, which the editor offers for the lists of a type. */
export interface LootLists {
  categories: string[];
  usages: string[];
  values: string[];
  tags: string[];
}

export interface LootOverview {
  /** `db/types.xml` first, then the registered files in order; only those that exist */
  files: LootFile[];
  lists: LootLists;
}

/** The types of one file with the revision they were read at. */
export interface LootContent {
  revision: string;
  types: LootType[];
  /** Names that occur more than once; the game uses the last entry, and so does an edit */
  duplicates: string[];
}

/**
 * A save of loot types: `set` replaces a type of that name or adds it at the end, `remove` deletes
 * the types of those names. Everything else in the file stays as it is. `revision` is the one read;
 * a file changed since is refused with `stale`.
 */
export interface LootSave {
  path: string;
  revision: string;
  set: LootType[];
  remove: string[];
}
