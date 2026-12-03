import type {
  Accounts,
  AccountsUpdate,
  ApplyRequest,
  Backup,
  Ban,
  BanRequest,
  ConfigCheck,
  ConfigFile,
  ConfigPackage,
  ConfigState,
  ContentSave,
  EconomyOverview,
  FileComparison,
  InstanceSave,
  KickRequest,
  KnownPlayer,
  LoginRequest,
  LogChunk,
  LogFile,
  LogSearch,
  MetricRange,
  Metrics,
  NewUser,
  PackagePreview,
  PasswordChange,
  Progress,
  RestartPlan,
  RestoreRequest,
  ServerAction,
  ServerEvent,
  Session,
  SetupInfo,
  SetupRequest,
  Status,
  TellRequest,
  UpdateState,
  User,
  UserUpdate,
  Whitelist,
  WhitelistInput,
  WipeScope,
  WorkshopItem,
  WorkshopSearch,
} from '../../src/shared/types';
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

async function send<T>(method: string, url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${url}`, { method, ...init });
  const data = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (response.status === 401 && url !== '/login') window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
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

type Staged = { preview: PackagePreview | null };
type FileText = { content: string; revision: string };

/** A manager that hangs this long counts as unreachable. */
const REACHABLE_MS = 5000;

export const api = {
  /** Gives up after a few seconds, so a manager that hangs counts as unreachable */
  session: () => send<Session>('GET', '/session', { signal: AbortSignal.timeout(REACHABLE_MS) }),
  login: (login: LoginRequest) => request('POST', '/login', login),
  logout: () => request('POST', '/logout'),
  /** Ends every session of the signed-in user */
  logoutEverywhere: () => request('POST', '/logout/all'),
  /** Ends the user's other sessions; this browser stays signed in */
  changePassword: (change: PasswordChange) => request('PUT', '/account/password', change),

  users: () => request<User[]>('GET', '/users'),
  createUser: (user: NewUser) => request<User[]>('POST', '/users', user),
  /** Ends the user's sessions */
  updateUser: (name: string, update: UserUpdate) => request<User[]>('PUT', `/users/${encodeURIComponent(name)}`, update),
  deleteUser: (name: string) => request<User[]>('DELETE', `/users/${encodeURIComponent(name)}`),

  setupInfo: () => request<SetupInfo>('GET', '/setup'),
  setup: (setup: SetupRequest) => request('POST', '/setup', setup),
  /** `code` while `SetupInfo.codeRequired`; a wrong one is refused with 403 */
  verifySteam: (username: string, password: string, code?: string) => request('POST', '/verify/steam', { username, password, code }),
  /** Where the Steam check that runs is, null without one or before its first step */
  steamCheck: () => request<{ progress: Progress | null }>('GET', '/verify/steam'),
  /** `code` while `SetupInfo.codeRequired`; a wrong one is refused with 403 */
  verifyApiKey: (key: string, code?: string) => request('POST', '/verify/api-key', { key, code }),
  accounts: () => request<Accounts>('GET', '/accounts'),
  updateAccounts: (update: AccountsUpdate) => request<Accounts>('PUT', '/accounts', update),

  /** Gives up after a few seconds, so a manager that hangs counts as unreachable */
  status: () => send<Status>('GET', '/status', { signal: AbortSignal.timeout(REACHABLE_MS) }),
  action: (action: ServerAction) => request('POST', `/server/${action}`),
  planRestart: (minutes: number) => request<{ restart: RestartPlan | null }>('POST', '/restart/plan', { minutes }),
  cancelRestart: () => request('DELETE', '/restart/plan'),
  checkUpdates: () => request<UpdateState>('POST', '/updates/check'),
  applyUpdates: () => request<UpdateState>('POST', '/updates/apply'),
  /** The newest events, of one group or of all */
  events: (limit: number, group?: EventGroup) => request<ServerEvent[]>('GET', `/events?limit=${limit}${group ? `&group=${group}` : ''}`),
  rcon: (command: string) => request<{ response: string }>('POST', '/rcon', { command }),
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
  knownPlayers: (search: string) => request<KnownPlayer[]>('GET', `/players/known?q=${encodeURIComponent(search)}`),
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
  updateHook: (id: string, update: HookUpdate) => request<Hook>('PUT', `/hooks/${id}`, update),
  deleteHook: (id: string) => request('DELETE', `/hooks/${id}`),
  testHook: (id: string) => request<Delivery>('POST', `/hooks/${id}/test`),

  config: () => request<ConfigState>('GET', '/config'),
  /** Refused with 409 and `stale` when the file changed since `revision` */
  saveInstance: (save: InstanceSave) => request<ConfigState>('PUT', '/config/instance', save),
  saveContent: (save: ContentSave) => request<ConfigState>('PUT', '/config/content', save),
  missions: () => request<string[]>('GET', '/missions'),
  resolveMod: (input: string) => request<{ items: WorkshopItem[] }>('POST', '/mods/resolve', { input }),
  searchWorkshop: (text: string, page: number) =>
    request<WorkshopSearch>('GET', `/workshop/search?q=${encodeURIComponent(text)}&page=${page}`),

  files: () => request<ConfigFile[]>('GET', '/files'),
  /** The text and its revision, which changes with every change of the file */
  readFile: (path: string) => request<FileText>('GET', `/files/content${query(path)}`),
  /**
   * Replaces the `revision` that was read, or creates the file for `null`. Refused with 409 when the
   * file exists already or, with `stale`, changed since; with 422 and `{ error, line }` for XML or
   * JSON that is not well-formed, unless `force`.
   */
  writeFile: (path: string, content: string, revision: string | null, force = false) =>
    request<{ revision: string }>('PUT', '/files/content', { path, content, revision, force }),
  deleteFile: (path: string) => request('DELETE', `/files${query(path)}`),

  economy: () => request<EconomyOverview>('GET', '/economy'),
  /** Into a mod's folder, or into misc for a mod id of null */
  addEconomyFile: (modId: string | null, name: string, content: string) =>
    request<{ type: string }>('POST', '/economy/files', { modId, name, content }),
  addShippedFile: (modId: string, path: string) => request<{ type: string }>('POST', `/economy/mods/${modId}/files`, { path }),
  removeEconomyFile: (folder: string, name: string) =>
    request('DELETE', `/economy/files?folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(name)}`),
  /** Into a mod's folder, or into misc for a mod id of null; refused with 409 when a name is taken there */
  moveEconomyFolder: (from: string, modId: string | null) =>
    request<{ folder: string; count: number }>('POST', '/economy/folders/move', { from, modId }),
  addVanilla: () => request<{ file: string; count: number }>('POST', '/economy/vanilla'),
  checks: () => request<ConfigCheck>('GET', '/checks'),
  /** A crash report as Markdown */
  crash: (name: string) => text(`/crashes/${name}`),
  crashUrl: (name: string) => `/api/crashes/${name}/download`,

  packages: () => request<ConfigPackage[]>('GET', '/packages'),
  createPackage: (label?: string) => request<ConfigPackage>('POST', '/packages', { label }),
  deletePackage: (name: string) => request('DELETE', `/packages/${name}`),
  packageUrl: (name: string) => `/api/packages/${name}/download`,
  staged: () => request<Staged>('GET', '/packages/staged'),
  stageUpload: (file: File) => upload<Staged>('/packages/staged', file),
  stagePackage: (name: string) => request<Staged>('POST', `/packages/${name}/stage`),
  compareStaged: (path: string) => request<FileComparison>('GET', `/packages/staged/compare${query(path)}`),
  applyStaged: (selection: ApplyRequest) => request('POST', '/packages/staged/apply', selection),
  discardStaged: () => request('DELETE', '/packages/staged'),

  backups: () => request<Backup[]>('GET', '/backups'),
  createBackup: () => request('POST', '/backups'),
  uploadBackup: (file: File) => upload<Backup>('/backups/upload', file),
  restoreBackup: (name: string, restore: RestoreRequest) => request('POST', `/backups/${name}/restore`, restore),
  deleteBackup: (name: string) => request('DELETE', `/backups/${name}`),
  backupUrl: (name: string) => `/api/backups/${name}/download`,
  wipe: (scope: WipeScope) => request('POST', '/world/wipe', { scope }),
};
