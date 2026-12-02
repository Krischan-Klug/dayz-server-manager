// Formatting of sizes, times and durations for display, in the browser's locale and time zone.

/** Time left until `to`, to the second below an hour. */
export function formatCountdown(to: string, now: number): string {
  const seconds = Math.max(0, Math.round((new Date(to).getTime() - now) / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return `${hours} h ${String(minutes).padStart(2, '0')} min`;
  return `${minutes}:${String(seconds % 60).padStart(2, '0')} min`;
}

/** "45 min", "5 h 30 min", "3 d 4 h", or "Permanent" for no end. */
export function formatTimeLeft(minutes: number | null): string {
  if (minutes === null) return 'Permanent';
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  return `${Math.floor(minutes / (24 * 60))} d ${Math.floor((minutes % (24 * 60)) / 60)} h`;
}

export const formatTime = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

/** Weekday and time, for points within the last week. */
export const formatWeekdayTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });

export const formatDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });

/** "Today", "Yesterday" or the date: the heading of a day in a list by day. */
function formatDay(iso: string, now = new Date()): string {
  const day = new Date(iso).toDateString();
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (day === now.toDateString()) return 'Today';
  return day === yesterday.toDateString() ? 'Yesterday' : formatDate(iso);
}

export const formatDateTime = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** The time alone today, else date and time. */
export const formatWhen = (iso: string) =>
  new Date(iso).toDateString() === new Date().toDateString() ? formatTime(iso) : formatDateTime(iso);

export const formatCount = (value: number) => value.toLocaleString();

/** Items in their order, split into runs of the same local day, each headed by `formatDay`. */
export function byDay<T extends { at: string }>(items: T[], now = new Date()): { day: string; items: T[] }[] {
  const days: { day: string; items: T[] }[] = [];
  for (const item of items) {
    const day = formatDay(item.at, now);
    const last = days.at(-1);
    if (last?.day === day) last.items.push(item);
    else days.push({ day, items: [item] });
  }
  return days;
}
