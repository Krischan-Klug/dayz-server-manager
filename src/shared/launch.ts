// The game's launch arguments as the instance keeps them: one list, the only truth. The UI switches
// single arguments on and off in it; everything else in the list stays as it is.

/** Matches arguments by their name, the part before `=`, in any case, as the game reads them. */
const named = (name: string) => (arg: string) => arg.split('=', 1)[0]!.toLowerCase() === name.toLowerCase();

/** Puts `arg` where the first argument of that name was, or at the end, and drops every other one of that name. */
function place(args: string[], name: string, arg: string | undefined): string[] {
  const matches = named(name);
  const at = args.findIndex(matches);
  const rest = args.filter((other) => !matches(other));
  if (arg === undefined) return rest;
  if (at === -1) return [...rest, arg];
  // Nothing before the first match was removed, so it goes back to the same position.
  return [...rest.slice(0, at), arg, ...rest.slice(at)];
}

/** Whether a flag such as `-adminlog` is in the list. */
export const hasFlag = (args: string[], flag: string): boolean => args.some(named(flag));

/** The list with the flag in it once, as it was spelled, or without it. */
export const withFlag = (args: string[], flag: string, on: boolean): string[] =>
  place(args, flag, on ? (args.find(named(flag)) ?? flag) : undefined);

/** The value of a `-name=value` argument, undefined when it is not in the list. */
export function argValue(args: string[], name: string): string | undefined {
  const arg = args.find(named(name));
  return arg?.includes('=') ? arg.slice(arg.indexOf('=') + 1) : undefined;
}

/** The list with `-name=value` in it once, or without that argument when there is no value. */
export const withArgValue = (args: string[], name: string, value: string | number | undefined): string[] =>
  place(args, name, value === undefined ? undefined : `${name}=${value}`);
