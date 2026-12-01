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
  /** Follows the host until `close`, reconnecting quietly. */
  watch(listener: HostListener): void;
  close(): void;
}
