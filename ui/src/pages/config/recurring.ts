// The messages repeated while the server runs, in the Messages form.
import { INSTANCE_BOUNDS } from '../../../../src/shared/limits';
import { numberError } from '../../components';
import type { ListProblem } from './form';

/** One recurring message as the form holds it: the interval as typed. */
export interface Recurring {
  text: string;
  everyMinutes: string;
  enabled: boolean;
}

/** The interval's limits, in minutes. */
export const EVERY = INSTANCE_BOUNDS.everyMinutes;

/** The problem with the recurring messages, the rows without a text first, then those with a wrong interval. */
export function recurringProblem(recurring: Recurring[]): ListProblem | undefined {
  const rowsWhere = (bad: (message: Recurring) => unknown) => recurring.flatMap((message, index) => (bad(message) ? [index] : []));
  const noText = rowsWhere((message) => !message.text.trim());
  if (noText.length > 0) return { message: 'Every message needs a text', rows: noText, input: 'text' };
  const intervalError = (message: Recurring) => numberError(message.everyMinutes, EVERY.min, EVERY.max);
  const wrong = rowsWhere(intervalError);
  return wrong.length > 0 ? { message: `Interval: ${intervalError(recurring[wrong[0]!]!)}`, rows: wrong, input: 'everyMinutes' } : undefined;
}
