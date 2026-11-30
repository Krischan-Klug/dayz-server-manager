// The restart plan as pure logic: no clock, no I/O. The runner feeds it the time and the
// server's state and carries out what it returns.
import type { RestartReason } from '../shared/types.js';

/** A scheduled restart is skipped when the server would have been up for less than this. */
export const MIN_UPTIME_MS = 30 * 60_000;

const KIND_ORDER: RestartReason['kind'][] = ['schedule', 'manual', 'game', 'mods'];

export interface Plan {
  at: Date;
  reasons: RestartReason[];
}

export interface PlanSettings {
  /** Local times, HH:MM */
  times: string[];
  warnMinutes: number[];
  message: string;
}

export interface ServerView {
  /** The server process runs */
  up: boolean;
  busy: boolean;
  startedAt: Date | null;
  /** Null while unknown (no RCon) */
  playersOnline: number | null;
}

export type PlanAction = { type: 'say'; text: string } | { type: 'restart'; reasons: RestartReason[] };

/** The next time one of the local `HH:MM` times occurs strictly after `after`. */
export function nextOccurrence(times: string[], after: Date): Date | null {
  const candidates = times.flatMap((time) => {
    const [hours, minutes] = time.split(':').map(Number);
    return [0, 1].map((dayOffset) => {
      const date = new Date(after);
      date.setDate(date.getDate() + dayOffset);
      date.setHours(hours!, minutes!, 0, 0);
      return date;
    });
  });
  const upcoming = candidates.filter((date) => date > after).sort((a, b) => a.getTime() - b.getTime());
  return upcoming[0] ?? null;
}

/** One reason per kind, mods united, in a fixed order. */
export function mergeReasons(a: RestartReason[], b: RestartReason[]): RestartReason[] {
  const byKind = new Map<RestartReason['kind'], RestartReason>();
  for (const reason of [...a, ...b]) {
    const earlier = byKind.get(reason.kind);
    if (reason.kind === 'mods' && earlier?.kind === 'mods') {
      const mods = new Map([...earlier.mods, ...reason.mods].map((mod) => [mod.id, mod]));
      byKind.set('mods', { kind: 'mods', mods: [...mods.values()] });
    } else {
      byKind.set(reason.kind, reason);
    }
  }
  return KIND_ORDER.flatMap((kind) => {
    const reason = byKind.get(kind);
    return reason ? [reason] : [];
  });
}

function describe(reason: RestartReason): string {
  switch (reason.kind) {
    case 'schedule':
      return 'scheduled restart';
    case 'manual':
      return 'manual restart';
    case 'game':
      return 'game update';
    case 'mods':
      return `mod update (${reason.mods.map((mod) => mod.title).join(', ')})`;
  }
}

export const reasonText = (reasons: RestartReason[]) => reasons.map(describe).join(', ');

export const restartMessage = (template: string, minutes: number, reasons: RestartReason[]) =>
  template.replaceAll('{minutes}', String(minutes)).replaceAll('{reason}', reasonText(reasons));

const earlier = (a: Date, b: Date) => (a <= b ? a : b);

/**
 * The one restart that is planned next. Requests (updates, manual) are merged into one; the next
 * scheduled time joins them when it comes first or would follow within the minimum uptime, so a
 * single restart serves every reason.
 */
export class RestartPlanner {
  private requested: Plan | null = null;
  /** Scheduled times up to here are done or skipped. */
  private floor: Date;
  private warned = new Set<number>();
  /** Plan time the warnings were sent for */
  private warnedFor: number | null = null;

  constructor(now: Date) {
    this.floor = now;
  }

  current(server: ServerView, settings: PlanSettings): Plan | null {
    if (!server.up) return null;
    const scheduled = this.scheduled(settings.times, server.startedAt);
    const requested = this.requested;
    if (!requested) return scheduled && { at: scheduled, reasons: [{ kind: 'schedule' }] };
    if (!scheduled || scheduled.getTime() > requested.at.getTime() + MIN_UPTIME_MS) return requested;
    return { at: earlier(scheduled, requested.at), reasons: mergeReasons([{ kind: 'schedule' }], requested.reasons) };
  }

  /** Adds a request; the earlier time wins. Returns whether anything changed. */
  request(reasons: RestartReason[], at: Date): boolean {
    const before = JSON.stringify(this.requested);
    this.requested = this.requested
      ? { at: earlier(this.requested.at, at), reasons: mergeReasons(this.requested.reasons, reasons) }
      : { at, reasons: mergeReasons([], reasons) };
    return JSON.stringify(this.requested) !== before;
  }

  /** Drops the current plan, including its scheduled time. Returns it and whether players were warned. */
  cancel(server: ServerView, settings: PlanSettings): { plan: Plan; warned: boolean } | null {
    const plan = this.current(server, settings);
    if (!plan) return null;
    const scheduled = this.scheduled(settings.times, server.startedAt);
    if (scheduled && plan.reasons.some((reason) => reason.kind === 'schedule')) this.floor = scheduled;
    const warned = this.warned.size > 0;
    this.requested = null;
    this.clearWarnings();
    return { plan, warned };
  }

  /** Forgets everything planned; used when the server stops or is started by hand. */
  reset(now: Date): void {
    this.requested = null;
    this.floor = now;
    this.clearWarnings();
  }

  tick(now: Date, server: ServerView, settings: PlanSettings): PlanAction[] {
    if (!server.up) {
      this.reset(now);
      return [];
    }
    const plan = this.current(server, settings);
    if (!plan) return [];

    // An empty server needs no countdown, except for the fixed schedule.
    const urgent = plan.reasons.some((reason) => reason.kind !== 'schedule');
    if (now >= plan.at || (urgent && server.playersOnline === 0)) {
      if (server.busy) return [];
      this.reset(now);
      return [{ type: 'restart', reasons: plan.reasons }];
    }
    // Times added later must not reach into the past.
    this.floor = new Date(Math.max(this.floor.getTime(), now.getTime()));
    return this.warn(now, plan, settings);
  }

  /** Announces the closest threshold crossed since the last tick, never several at once. */
  private warn(now: Date, plan: Plan, settings: PlanSettings): PlanAction[] {
    if (this.warnedFor === null || plan.at.getTime() > this.warnedFor) this.warned.clear();
    this.warnedFor = plan.at.getTime();
    const minutesLeft = (plan.at.getTime() - now.getTime()) / 60_000;
    const due = settings.warnMinutes.filter((minutes) => minutesLeft <= minutes && !this.warned.has(minutes));
    if (due.length === 0) return [];
    due.forEach((minutes) => this.warned.add(minutes));
    return [{ type: 'say', text: restartMessage(settings.message, Math.ceil(minutesLeft), plan.reasons) }];
  }

  private clearWarnings(): void {
    this.warned.clear();
    this.warnedFor = null;
  }

  /** The next scheduled time after the floor at which the server has been up long enough. */
  private scheduled(times: string[], startedAt: Date | null): Date | null {
    let at = nextOccurrence(times, this.floor);
    while (at && startedAt && at.getTime() - startedAt.getTime() < MIN_UPTIME_MS) at = nextOccurrence(times, at);
    return at;
  }
}
