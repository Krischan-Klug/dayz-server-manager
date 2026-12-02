// The list of scheduled restart times in the Restarts form.

/** The problem with the list of times, or undefined when it is fine. */
export function timesProblem(times: string[]): string | undefined {
  if (times.some((time) => !time)) return 'Every row needs a time';
  const twice = times.find((time, index) => times.indexOf(time) !== index);
  return twice ? `${twice} is listed twice` : undefined;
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
