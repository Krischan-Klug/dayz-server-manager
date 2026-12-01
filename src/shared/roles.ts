// Who may do what, shared by the manager, which enforces it, and the UI, which shows only what is allowed.

/** From the least to the most rights; each role may do everything the ones before it may. */
export const ROLES = ['moderator', 'admin', 'owner'] as const;
export type Role = (typeof ROLES)[number];

/** Every area of the manager with the least role that may use it and what it covers. */
export const PERMISSIONS = {
  view: { role: 'moderator', label: 'Overview, live log, log files and performance' },
  players: { role: 'moderator', label: 'Players: messages, kicks, bans, whitelist and priority queue' },
  server: { role: 'admin', label: 'Start, stop, restart, updates and RCon commands' },
  config: { role: 'admin', label: 'Mods, config, hooks and config files' },
  data: { role: 'admin', label: 'Backups, wipes, export and import, crash reports' },
  accounts: { role: 'owner', label: 'Accounts: Steam login, Steam Web API key, in-game admin password' },
  users: { role: 'owner', label: 'Users' },
} as const satisfies Record<string, { role: Role; label: string }>;
export type Permission = keyof typeof PERMISSIONS;

const rank = (role: Role) => ROLES.indexOf(role);

export const can = (role: Role, permission: Permission): boolean => rank(role) >= rank(PERMISSIONS[permission].role);

/** What a role may do beyond the role below it. */
export const permissionsAdded = (role: Role): Permission[] =>
  (Object.keys(PERMISSIONS) as Permission[]).filter((permission) => PERMISSIONS[permission].role === role);

export const ROLE_LABELS: Record<Role, string> = { moderator: 'Moderator', admin: 'Admin', owner: 'Owner' };

/** User names: 3 to 32 lowercase letters, digits, dots, underscores and hyphens. */
export const USER_NAME = /^[a-z0-9._-]{3,32}$/;
export const USER_NAME_RULE = '3 to 32 characters: letters, digits, ".", "_" and "-"';
export const MIN_PASSWORD_LENGTH = 10;
/** The name of the owner whose password is `UI_PASSWORD`; no stored user can take it. */
export const BUILT_IN_OWNER = 'owner';
