/** How a game process ended. Times are ISO strings from the host's clock. */
export interface HostExit {
  code: number | null;
  signal: string | null;
  at: string;
}

export interface HostStatus {
  running: boolean;
  pid: number | null;
  startedAt: string | null;
  /** The last exit, null when nothing has run yet */
  exit: HostExit | null;
  /** The host is shutting down */
  stopping: boolean;
}

/** Load of the game process and what the host has. */
export interface HostStats {
  /** Percent of one core over the last seconds, may exceed 100; null while no game runs */
  cpu: number | null;
  /** Resident bytes; null while no game runs */
  memory: number | null;
  cores: number;
  /** The host's memory limit, else the machine's memory */
  memoryTotal: number;
}

export type StopSignal = 'SIGTERM' | 'SIGKILL';

export interface HostListener {
  /** The host is reachable (again). `status` is its state at that moment; events it missed follow. */
  connected(status: HostStatus): void;
  /** The host is not reachable. Reported once per outage, also when it never was reachable. */
  disconnected(reason: string): void;
  /** A line of the game's output and when it was written */
  line(text: string, at: string): void;
  exit(exit: HostExit): void;
  /** The host is shutting down and stops the process on its own unless it ends first. */
  stopping(): void;
}

/** Runs the DayZ server process on the manager's behalf, so the game outlives manager restarts. */
export interface ProcessHost {
  readonly reachable: boolean;
  status(): Promise<HostStatus>;
  start(args: string[]): Promise<HostStatus>;
  stop(signal: StopSignal): Promise<void>;
  stats(): Promise<HostStats>;
  /** Follows the host until `close`, reconnecting quietly. */
  watch(listener: HostListener): void;
  close(): void;
}
