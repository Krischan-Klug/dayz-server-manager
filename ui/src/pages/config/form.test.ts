import { describe, expect, it } from 'vitest';
import { rebase, same } from './form';

describe('same', () => {
  it('compares values by content', () => {
    expect(same({ a: [1, 2] }, { a: [1, 2] })).toBe(true);
    expect(same({ a: [1, 2] }, { a: [2, 1] })).toBe(false);
    expect(same('15', 15)).toBe(false);
  });
});

describe('rebase', () => {
  const base = { name: 'Server', maxPlayers: '60', times: ['04:00'] };

  it('takes the new saved values when nothing was changed', () => {
    const saved = { name: 'Renamed', maxPlayers: '40', times: ['06:00'] };
    expect(rebase(base, base, saved)).toEqual(saved);
  });

  it('keeps what the user changed and takes the rest from the new saved values', () => {
    const draft = { ...base, maxPlayers: '50', times: ['04:00', '16:00'] };
    const saved = { name: 'Renamed', maxPlayers: '40', times: ['06:00'] };
    expect(rebase(draft, base, saved)).toEqual({ name: 'Renamed', maxPlayers: '50', times: ['04:00', '16:00'] });
  });

  it('decides per field against the values the draft started from', () => {
    const draft = { ...base, name: 'Server' };
    const saved = { ...base, name: 'Renamed' };
    expect(rebase(draft, base, saved).name).toBe('Renamed');
    expect(rebase({ ...base, name: 'Mine' }, base, saved).name).toBe('Mine');
  });
});
