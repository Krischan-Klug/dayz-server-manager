import type {
  Accounts,
  AccountsUpdate,
  ApplyRequest,
  Backup,
  Checks,
  ConfigFile,
  ConfigPackage,
  ContentConfig,
  CrashReport,
  EconomyOverview,
  FileComparison,
  InstanceConfig,
  PackagePreview,
  RestartPlan,
  RestoreRequest,
  ServerAction,
  ServerConfig,
  ServerEvent,
  Session,
  SetupInfo,
  SetupRequest,
  Status,
  UpdateState,
  VanillaReport,
  WorkshopItem,
  WorkshopSearch,
} from '../../src/shared/types';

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

export const api = {
  session: () => request<Session>('GET', '/session'),
  login: (password: string) => request('POST', '/login', { password }),
  logout: () => request('POST', '/logout'),

  setupInfo: () => request<SetupInfo>('GET', '/setup'),
  setup: (setup: SetupRequest) => request('POST', '/setup', setup),
  verifySteam: (username: string, password: string) => request('POST', '/verify/steam', { username, password }),
  verifyApiKey: (key: string) => request('POST', '/verify/api-key', { key }),
  accounts: () => request<Accounts>('GET', '/accounts'),
  updateAccounts: (update: AccountsUpdate) => request<Accounts>('PUT', '/accounts', update),

  status: () => request<Status>('GET', '/status'),
  action: (action: ServerAction) => request('POST', `/server/${action}`),
  planRestart: (minutes: number) => request<{ restart: RestartPlan | null }>('POST', '/restart/plan', { minutes }),
  cancelRestart: () => request('DELETE', '/restart/plan'),
  checkUpdates: () => request<UpdateState>('POST', '/updates/check'),
  applyUpdates: () => request<{ restart: RestartPlan | null }>('POST', '/updates/apply'),
  events: (limit: number) => request<ServerEvent[]>('GET', `/events?limit=${limit}`),
  testNotification: () => request<{ ok: boolean; error: string | null }>('POST', '/notifications/test'),
  rcon: (command: string) => request<{ response: string }>('POST', '/rcon', { command }),
  say: (message: string) => request('POST', '/say', { message }),
  kick: (id: number, reason: string) => request('POST', `/players/${id}/kick`, { reason }),

  config: () => request<ServerConfig>('GET', '/config'),
  saveInstance: (instance: InstanceConfig) => request<ServerConfig>('PUT', '/config/instance', instance),
  saveContent: (content: ContentConfig) => request<ServerConfig>('PUT', '/config/content', content),
  missions: () => request<string[]>('GET', '/missions'),
  resolveMod: (input: string) => request<{ items: WorkshopItem[] }>('POST', '/mods/resolve', { input }),
  searchWorkshop: (text: string, page: number) =>
    request<WorkshopSearch>('GET', `/workshop/search?q=${encodeURIComponent(text)}&page=${page}`),

  files: () => request<ConfigFile[]>('GET', '/files'),
  readFile: (path: string) => request<{ content: string }>('GET', `/files/content${query(path)}`),
  /** Refused with 422 and a `SyntaxRejection` for XML or JSON that is not well-formed, unless `force` */
  writeFile: (path: string, content: string, force = false) => request('PUT', `/files/content${query(path)}`, { content, force }),
  deleteFile: (path: string) => request('DELETE', `/files${query(path)}`),

  economy: () => request<EconomyOverview>('GET', '/economy'),
  addEconomyFile: (folder: string, name: string, content: string) =>
    request<{ type: string }>('POST', '/economy/files', { folder, name, content }),
  addShippedFile: (modId: string, path: string) => request<{ type: string }>('POST', `/economy/mods/${modId}/files`, { path }),
  removeEconomyFile: (folder: string, name: string) =>
    request('DELETE', `/economy/files?folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(name)}`),
  moveEconomyFolder: (from: string, modId: string) =>
    request<{ folder: string; count: number }>('POST', '/economy/folders/move', { from, modId }),
  vanilla: () => request<VanillaReport>('GET', '/economy/vanilla'),
  addVanilla: () => request<{ file: string; count: number }>('POST', '/economy/vanilla'),
  checks: () => request<Checks>('GET', '/checks'),
  crashes: () => request<CrashReport[]>('GET', '/crashes'),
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
  createBackup: () => request<Backup>('POST', '/backups'),
  uploadBackup: (file: File) => upload<Backup>('/backups/upload', file),
  restoreBackup: (name: string, restore: RestoreRequest) => request('POST', `/backups/${name}/restore`, restore),
  deleteBackup: (name: string) => request('DELETE', `/backups/${name}`),
  backupUrl: (name: string) => `/api/backups/${name}/download`,
};
