import { describe, expect, it } from 'vitest';
import { EVERY, recurringProblem, type Recurring } from './recurring';

const message = (text: string, everyMinutes = '30'): Recurring => ({ text, everyMinutes, enabled: true });

describe('recurringProblem', () => {
  it('accepts no messages and complete ones', () => {
    expect(recurringProblem([])).toBeUndefined();
    expect(recurringProblem([message('Join our Discord'), message('Vote for us', '60')])).toBeUndefined();
  });

  it('marks the texts of the rows without one first', () => {
    expect(recurringProblem([message(' '), message('Hello', ''), message('')])).toEqual({ message: 'Every message needs a text', rows: [0, 2], input: 'text' });
  });

  it('then marks the intervals that are wrong, naming the first problem', () => {
    expect(recurringProblem([message('A'), message('B', ''), message('C', String(EVERY.max + 1))])).toEqual({
      message: 'Interval: Required',
      rows: [1, 2],
      input: 'everyMinutes',
    });
  });
});
