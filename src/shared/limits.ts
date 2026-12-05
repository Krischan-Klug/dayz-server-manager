// Bounds of the numbers people enter: the API refuses what lies outside them, the UI's inputs offer no more.

/** Smallest and, where there is one, largest value of a whole number. */
interface Bounds {
  min: number;
  max?: number;
}

const MINUTES_PER_DAY = 24 * 60;

/** The numbers of the instance settings. */
export const INSTANCE_BOUNDS = {
  /** A DayZ server takes no more players than this */
  maxPlayers: { min: 1, max: 127 },
  /** Server starts whose logs and dumps are kept */
  keepLogs: { min: 1 },
  /** Minutes between two questions to Steam about updates */
  checkMinutes: { min: 2 },
  /** Minutes of countdown before a restart planned for an update */
  restartDelayMinutes: { min: 0 },
  /** Minutes between two sendings of a recurring message */
  everyMinutes: { min: 1, max: MINUTES_PER_DAY },
  /** Automatic backups that are kept */
  backupKeep: { min: 1 },
} satisfies Record<string, Bounds>;

/** Minutes until a restart planned by hand. */
export const RESTART_PLAN_MINUTES = { min: 1, max: MINUTES_PER_DAY } satisfies Bounds;

/** Results on one page of a Workshop search, as Steam is asked for them. */
export const WORKSHOP_PAGE_SIZE = 20;
/** The last page of a Workshop search that can be asked for. */
export const WORKSHOP_MAX_PAGE = 500;

/** The most characters of the name a person gives a config package. */
export const PACKAGE_LABEL_MAX = 40;
