// The list of scheduled restart times in the Restarts form.
import type { ListProblem } from './form';

/** The problem with the list of times, or undefined when it is fine. */
export function timesProblem(times: string[]): ListProblem | undefined {
  const empty = times.flatMap((time, index) => (time ? [] : [index]));
  if (empty.length > 0) return { message: 'Every row needs a time', rows: empty };
  // A time is marked where it repeats one above it.
  const repeated = times.flatMap((time, index) => (times.indexOf(time) !== index ? [index] : []));
  return repeated.length > 0 ? { message: `${times[repeated[0]!]} is listed twice`, rows: repeated } : undefined;
}

/** The next full hour six hours after the last time that is not taken yet; empty when all 24 are taken. */
export function nextTime(times: string[]): string {
  const last = times.findLast(Boolean);
  let hour = last ? Number(last.split(':')[0]) + 6 : 12;
  for (let tries = 0; tries < 24; tries++, hour++) {
    const time = `${String(hour % 24).padStart(2, '0')}:00`;
    if (!times.includes(time)) return time;
  }
  return '';
}
