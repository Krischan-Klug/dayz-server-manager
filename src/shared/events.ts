// The events: the types the history keeps, the signals only hooks get, and the group, label and
// colour of each, shared by the manager and the UI.

/** The events the history keeps. */
export const EVENT_TYPES = [
  'started',
  'stopped',
  'restarted',
  'crashed',
  /** A start nobody waited for failed: auto-start, a crash restart, the start after a restart */
  'start-failed',
  /** The game did not shut down cleanly in time and got SIGKILL */
  'killed',
  /** A running server stopped answering RCon; recorded again only after it answered */
  'unresponsive',
  /** It answers RCon again */
  'responsive',
  'updated',
  'update-failed',
  /** A mod update brought economy files that are not loaded yet */
  'economy-files',
  'backup',
  /** A backup that was asked for or due could not be taken */
  'backup-failed',
  'restored',
  'imported',
  /** A restore, wipe or config package import failed */
  'operation-failed',
  'kicked',
  'banned',
  'unbanned',
  'wiped',
  /** A user changed the configuration, the users, the hooks or the restart plan, or sent an RCon command */
  'changed',
  /** The data volume ran low on space; recorded again only after it recovered */
  'disk-low',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** The history keeps the newest this many events: a busy week of config work and more. */
export const EVENT_HISTORY = 2000;

/** Events that only hooks receive: they are not kept in the history. */
export const SIGNAL_TYPES = ['player-joined', 'player-left', 'player-killed'] as const;
type SignalType = (typeof SIGNAL_TYPES)[number];

/** Colour of an event in the history and of a Discord embed: `good` green, `warning` amber, `failure` red. */
export type Severity = 'neutral' | 'good' | 'warning' | 'failure';

/** Categories of events: the tag in the history and its filter, and the sections of a hook's events. */
export const EVENT_GROUPS = ['Server', 'Updates', 'Data', 'Players', 'Config', 'System'] as const;
export type EventGroup = (typeof EVENT_GROUPS)[number];

interface EventInfo {
  group: EventGroup;
  /** Short, for checkboxes and the title of a Discord embed */
  label: string;
  severity: Severity;
}

/** Every event once: its group, label and severity. */
export const EVENT_INFO: Record<EventType | SignalType, EventInfo> = {
  started: { group: 'Server', label: 'Server started', severity: 'good' },
  stopped: { group: 'Server', label: 'Server stopped', severity: 'neutral' },
  restarted: { group: 'Server', label: 'Server restarted', severity: 'good' },
  crashed: { group: 'Server', label: 'Server crashed', severity: 'failure' },
  'start-failed': { group: 'Server', label: 'Start failed', severity: 'failure' },
  killed: { group: 'Server', label: 'Server killed', severity: 'failure' },
  unresponsive: { group: 'Server', label: 'Server not responding', severity: 'warning' },
  responsive: { group: 'Server', label: 'Server responds again', severity: 'good' },
  updated: { group: 'Updates', label: 'Updated', severity: 'good' },
  'update-failed': { group: 'Updates', label: 'Update failed', severity: 'failure' },
  'economy-files': { group: 'Updates', label: 'New economy files', severity: 'warning' },
  backup: { group: 'Data', label: 'Backup created', severity: 'neutral' },
  'backup-failed': { group: 'Data', label: 'Backup failed', severity: 'failure' },
  restored: { group: 'Data', label: 'Backup restored', severity: 'warning' },
  imported: { group: 'Data', label: 'Config imported', severity: 'neutral' },
  'operation-failed': { group: 'Data', label: 'Operation failed', severity: 'failure' },
  wiped: { group: 'Data', label: 'World wiped', severity: 'warning' },
  kicked: { group: 'Players', label: 'Player kicked', severity: 'warning' },
  banned: { group: 'Players', label: 'Player banned', severity: 'warning' },
  unbanned: { group: 'Players', label: 'Player unbanned', severity: 'neutral' },
  'player-joined': { group: 'Players', label: 'Player joined', severity: 'neutral' },
  'player-left': { group: 'Players', label: 'Player left', severity: 'neutral' },
  'player-killed': { group: 'Players', label: 'Player killed', severity: 'warning' },
  changed: { group: 'Config', label: 'Config changed', severity: 'neutral' },
  'disk-low': { group: 'System', label: 'Low disk space', severity: 'warning' },
};
