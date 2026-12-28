import { describe, expect, it } from 'vitest';
import { inOrderOf } from './mods.js';

const mods = (...ids: string[]) => ids.map((id) => ({ id, name: id }));

describe('inOrderOf', () => {
  it('restores the earlier order, leaves out mods removed since and puts mods added since at the end', () => {
    const earlier = mods('1', '2', '3', '4');
    expect(inOrderOf(mods('3', '1', '9', '4', '2', '8'), earlier).map((mod) => mod.id)).toEqual(['1', '2', '3', '4', '9', '8']);
    expect(inOrderOf(mods('4', '2'), earlier).map((mod) => mod.id)).toEqual(['2', '4']);
  });
});
