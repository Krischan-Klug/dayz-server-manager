import type {
  Accounts,
  AccountsUpdate,
  Backup,
  Ban,
  BanRequest,
  ChatLog,
  ChatRun,
  ConfigCheck,
  ConfigFile,
  ConfigPackage,
  ConfigState,
  CotAdminInput,
  CotAdmins,
  ContentSave,
  EconomyOverview,
  EconomyPreview,
  LootContent,
  LootOverview,
  LootSave,
  FileComparison,
  FileSaved,
  FileText,
  ImportRequest,
  InstanceSave,
  KickRequest,
  KnownPlayer,
  KnownSort,
  LoginRequest,
  LogChunk,
  LogFile,
  LogSearch,
  ModSettings,
  ModSettingsSave,
  MetricRange,
  Metrics,
  NewUser,
  PasswordChange,
  RconAnswer,
  ResolvedMods,
  RestartPlan,
  RestoreRequest,
  ServerAction,
  ServerEvent,
  Session,
  SetupInfo,
  SetupRequest,
  StagedPackage,
  Status,
  SteamCheck,
  TellRequest,
  UpdateState,
  User,
  UserUpdate,
  Whitelist,
  WhitelistInput,
  WipeScope,
  WorkshopSearch,
} from '../../src/shared/types';
import type { ModuleId } from '../../src/shared/modules';
import type { EventGroup } from '../../src/shared/events';
import type { Delivery, Hook, HookInput, HookUpdate } from '../../src/shared/hooks';

export const UNAUTHORIZED_EVENT = 'dzm:unauthorized';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The whole error body, for errors that carry more than the message */
    readonly body: Record<string, unknown> | null = null,
  ) {
    super(message);
  }
}

/** A save refused because the config or the file changed since it was loaded. */
export const isStale = (error: unknown) => error instanceof ApiError && error.status === 409 && error.body?.stale === true;

/** A Steam check refused because the account has Steam Guard on and needs its code, or the code was not accepted. */
export const needsGuardCode = (error: unknown) => error instanceof ApiError && error.status === 422 && error.body?.guardRequired === true;

async function send<T>(method: string, url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${url}`, { method, ...init });
  const data = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  // A refused sign-in is a wrong password, not an ended session.
  if (response.status === 401 && !(method === 'POST' && url === '/session')) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  if (!response.ok) throw new ApiError(response.status, data?.error ?? response.statusText, data);
  return data as T;
}

/** A plain text resource. */
async function text(url: string): Promise<string> {
  const response = await fetch(`/api${url}`);
  if (response.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  if (!response.ok) throw new ApiError(response.status, response.statusText);
  return response.text();
}

const request = <T = unknown>(method: string, url: string, body?: unknown) =>
  send<T>(method, url, body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** Sends a .tar.gz as the raw body. */
const upload = <T>(url: string, file: File) => send<T>('POST', url, { headers: { 'content-type': 'application/gzip' }, body: file });

const query = (path: string) => `?path=${encodeURIComponent(path)}`;

/** A manager that hangs this long counts as unreachable. */
const REACHABLE_MS = 5000;

export const api = {
  /** Gives up after a few seconds, so a manager that hangs counts as unreachable */
  session: () => send<Session>('GET', '/session', { signal: AbortSignal.timeout(REACHABLE_MS) }),
  login: (login: LoginRequest) => request<Session>('POST', '/session', login),
  logout: () => request('DELETE', '/session'),
  /** Ends every session of the signed-in user */
  logoutEverywhere: () => request('DELETE', '/session/all'),
  /** Ends the user's other sessions; this browser stays signed in */
  changePassword: (change: PasswordChange) => request('PUT', '/session/password', change),

  users: () => request<User[]>('GET', '/users'),
  createUser: (user: NewUser) => request<User>('POST', '/users', user),
  /** Ends the user's sessions */
  updateUser: (name: string, update: UserUpdate) => request<User>('PATCH', `/users/${encodeURIComponent(name)}`, update),
  deleteUser: (name: string) => request('DELETE', `/users/${encodeURIComponent(name)}`),

  setupInfo: () => request<SetupInfo>('GET', '/setup'),
  setup: (setup: SetupRequest) => request<Session>('POST', '/setup', setup),
  /** `code` while `SetupInfo.codeRequired`; a wrong one is refused with 403. `guardCode` is the Steam Guard code of an account that has it on. */
  verifySteam: (username: string, password: string, code?: string, guardCode?: string) =>
    request('POST', '/verify/steam', { username, password, code, guardCode }),
  /** Where the Steam check that runs is, null without one or before its first step */
  steamCheck: () => request<SteamCheck>('GET', '/verify/steam'),
  /** `code` while `SetupInfo.codeRequired`; a wrong one is refused with 403 */
  verifyApiKey: (key: string, code?: string) => request('POST', '/verify/api-key', { key, code }),
  accounts: () => request<Accounts>('GET', '/accounts'),
  updateAccounts: (update: AccountsUpdate) => request<Accounts>('PATCH', '/accounts', update),

  /** Gives up after a few seconds, so a manager that hangs counts as unreachable */
  status: () => send<Status>('GET', '/status', { signal: AbortSignal.timeout(REACHABLE_MS) }),
  action: (action: ServerAction) => request('POST', `/server/${action}`),
  planRestart: (minutes: number) => request<{ restart: RestartPlan | null }>('POST', '/restart/plan', { minutes }),
  cancelRestart: () => request('DELETE', '/restart/plan'),
  checkUpdates: () => request<UpdateState>('POST', '/updates/check'),
  applyUpdates: () => request('POST', '/updates/apply'),
  /** The newest events, of one group or of all */
  events: (limit: number, group?: EventGroup) => request<ServerEvent[]>('GET', `/events?limit=${limit}${group ? `&group=${group}` : ''}`),
  rcon: (command: string) => request<RconAnswer>('POST', '/rcon', { command }),
  metrics: (range: MetricRange) => request<Metrics>('GET', `/metrics?range=${range}`),

  /** The manager's log and the game's output, as Server-Sent Events */
  liveLogUrl: '/api/logs/live',
  logFiles: () => request<LogFile[]>('GET', '/logs'),
  /** Whole lines ending at byte `before`, the end of the file without it */
  logChunk: (name: string, before?: number) =>
    request<LogChunk>('GET', `/logs/${encodeURIComponent(name)}${before === undefined ? '' : `?before=${before}`}`),
  searchLog: (name: string, text: string) => request<LogSearch>('GET', `/logs/${encodeURIComponent(name)}/search?q=${encodeURIComponent(text)}`),
  logUrl: (name: string) => `/api/logs/${encodeURIComponent(name)}/download`,

  /** To everyone in game */
  broadcast: (message: string) => request('POST', '/players/message', { message }),
  /** Refused with 409 when the slot no longer holds the player with this GUID */
  tell: (slot: number, tell: TellRequest) => request('POST', `/players/${slot}/message`, tell),
  /** Refused with 409 when the slot no longer holds the player with this GUID */
  kick: (slot: number, kick: KickRequest) => request('POST', `/players/${slot}/kick`, kick),
  chatRuns: () => request<ChatRun[]>('GET', '/players/chat'),
  chat: (name: string) => request<ChatLog>('GET', `/players/chat/${encodeURIComponent(name)}`),
  chatUrl: (name: string) => `/api/players/chat/${encodeURIComponent(name)}/download`,
  knownPlayers: (search: string, sort: KnownSort) => request<KnownPlayer[]>('GET', `/players/known?q=${encodeURIComponent(search)}&sort=${sort}`),
  bans: () => request<Ban[]>('GET', '/players/bans'),
  ban: (ban: BanRequest) => request('POST', '/players/bans', ban),
  /** Refused with 409 when entry `index` no longer bans `id` */
  unban: (ban: Ban) => request('DELETE', `/players/bans/${ban.index}?id=${encodeURIComponent(ban.id)}`),
  whitelist: () => request<Whitelist>('GET', '/players/whitelist'),
  saveWhitelist: (entries: WhitelistInput[]) => request<Whitelist>('PUT', '/players/whitelist', entries),
  /** Whether only the players on the whitelist can join; the next start applies it */
  enableWhitelist: (enabled: boolean) => request<Whitelist>('PUT', '/players/whitelist/enabled', { enabled }),
  priority: () => request<string[]>('GET', '/players/priority'),
  savePriority: (ids: string[]) => request<string[]>('PUT', '/players/priority', ids),

  hooks: () => request<Hook[]>('GET', '/hooks'),
  createHook: (input: HookInput) => request<Hook>('POST', '/hooks', input),
  /** Left-out fields stay as they are */
  updateHook: (id: string, update: HookUpdate) => request<Hook>('PATCH', `/hooks/${id}`, update),
  deleteHook: (id: string) => request('DELETE', `/hooks/${id}`),
  testHook: (id: string) => request<Delivery>('POST', `/hooks/${id}/test`),

  config: () => request<ConfigState>('GET', '/config'),
  /** Refused with 409 and `stale` when the file changed since `revision` */
  saveInstance: (save: InstanceSave) => request<ConfigState>('PUT', '/config/instance', save),
  saveContent: (save: ContentSave) => request<ConfigState>('PUT', '/config/content', save),
  missions: () => request<string[]>('GET', '/missions'),
  resolveMod: (input: string) => request<ResolvedMods>('POST', '/mods/resolve', { input }),
  searchWorkshop: (text: string, page: number) =>
    request<WorkshopSearch>('GET', `/workshop/search?q=${encodeURIComponent(text)}&page=${page}`),

  files: () => request<ConfigFile[]>('GET', '/files'),
  /** The text and its revision, which changes with every change of the file */
  readFile: (path: string) => request<FileText>('GET', `/files/content${query(path)}`),
  /** Where a file of the tree downloads from, the version on the server */
  fileUrl: (path: string) => `/api/files/download${query(path)}`,
  /**
   * Replaces the `revision` that was read, or creates the file for `null`. Refused with 409 when the
   * file exists already or, with `stale`, changed since; with 422 and `{ error, line }` for XML or
   * JSON that is not well-formed, unless `force`.
   */
  writeFile: (path: string, content: string, revision: string | null, force = false) =>
    request<FileSaved>('PUT', '/files/content', { path, content, revision, force }),
  deleteFile: (path: string) => request('DELETE', `/files${query(path)}`),

  economy: () => request<EconomyOverview>('GET', '/economy'),
  /** Into a mod's folder, or into misc for a mod id of null */
  addEconomyFile: (modId: string | null, name: string, content: string) =>
    request<EconomyOverview>('POST', '/economy/files', { modId, name, content }),
  /** A file of the mod's Workshop download, by its path there */
  addShippedFile: (modId: string, path: string) => request<EconomyOverview>('POST', '/economy/files', { modId, path }),
  setEconomyFileUnused: (modId: string, path: string, unused: boolean) => request<EconomyOverview>('POST', '/economy/unused', { modId, path, unused }),
  /** What a file of the mod's Workshop download would be when added; changes nothing */
  previewShippedFile: (modId: string, path: string) => request<EconomyPreview>('POST', '/economy/preview', { modId, path }),
  /** What a file would be when added into a mod's folder, or into misc for a mod id of null; changes nothing */
  previewEconomyFile: (modId: string | null, name: string, content: string) =>
    request<EconomyPreview>('POST', '/economy/preview', { modId, name, content }),
  removeEconomyFile: (folder: string, name: string) =>
    request('DELETE', `/economy/files?folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(name)}`),
  /** Into a mod's folder, or into misc for a mod id of null; refused with 409 when a name is taken there */
  moveEconomyFolder: (from: string, modId: string | null) =>
    request<EconomyOverview>('POST', '/economy/folders/move', { from, modId }),
  addVanilla: () => request<EconomyOverview>('POST', '/economy/vanilla'),
  lootFiles: () => request<LootOverview>('GET', '/loot'),
  /** The types of one file of `lootFiles` */
  lootTypes: (path: string) => request<LootContent>('GET', `/loot/types${query(path)}`),
  /** Refused with 409 and `stale` when the file changed since `revision`; answers the file as it is now */
  saveLootTypes: (save: LootSave) => request<LootContent>('PATCH', '/loot/types', save),
  checks: () => request<ConfigCheck>('GET', '/checks'),
  /** A crash report as Markdown */
  crash: (name: string) => text(`/crashes/${name}`),
  crashUrl: (name: string) => `/api/crashes/${name}`,

  packages: () => request<ConfigPackage[]>('GET', '/packages'),
  createPackage: (label?: string) => request<ConfigPackage>('POST', '/packages', { label }),
  deletePackage: (name: string) => request('DELETE', `/packages/${name}`),
  packageUrl: (name: string) => `/api/packages/${name}/download`,
  staged: () => request<StagedPackage>('GET', '/packages/staged'),
  stageUpload: (file: File) => upload<StagedPackage>('/packages/staged', file),
  stagePackage: (name: string) => request<StagedPackage>('POST', `/packages/${name}/stage`),
  compareStaged: (path: string) => request<FileComparison>('GET', `/packages/staged/compare${query(path)}`),
  importStaged: (selection: ImportRequest) => request('POST', '/packages/staged/import', selection),
  discardStaged: () => request('DELETE', '/packages/staged'),

  backups: () => request<Backup[]>('GET', '/backups'),
  createBackup: () => request('POST', '/backups'),
  uploadBackup: (file: File) => upload<Backup>('/backups/upload', file),
  restoreBackup: (name: string, restore: RestoreRequest) => request('POST', `/backups/${name}/restore`, restore),
  deleteBackup: (name: string) => request('DELETE', `/backups/${name}`),
  backupUrl: (name: string) => `/api/backups/${name}/download`,
  wipe: (scope: WipeScope) => request('POST', '/world/wipe', { scope }),

  // Mod modules: each refused with 409 while its mod is not in the mod list. A change while the
  // server runs is an operation that stops and starts it (202); while it is down it answers at once.
  modSettings: (module: ModuleId) => request<ModSettings>('GET', `/modules/${module}/settings`),
  /** The settings as saved while the server is down; while it runs, `{ ok: true }` for the restart that saves them */
  saveModSettings: (module: ModuleId, save: ModSettingsSave) => request<ModSettings | { ok: true }>('PUT', `/modules/${module}/settings`, save),
  cotAdmins: () => request<CotAdmins>('GET', '/modules/cot/admins'),
  addCotAdmin: (admin: CotAdminInput) => request('POST', '/modules/cot/admins', admin),
  setCotRoles: (id: string, roles: string[]) => request('PUT', `/modules/cot/admins/${encodeURIComponent(id)}`, { roles }),
  removeCotAdmin: (id: string) => request('DELETE', `/modules/cot/admins/${encodeURIComponent(id)}`),
};
