import { describe, expect, it } from 'vitest';
import type { LootType } from '../../../../src/shared/types';
import { applyLootDraft, createLootDraft, discardLootDraft, lootDirtyCount, lootSave, rebaseLootDraft, removeLootType, renameLootType, setLootType, validateLootType } from './lootDraft';

const type = (name: string, nominal = 10): LootType => ({ name, nominal, min: 1, lifetime: null, restock: null, quantmin: -1, quantmax: -1, cost: null, flags: null, category: null, usage: [], value: [], tag: [] });

describe('loot drafts', () => {
  it('applies edits and discards them', () => {
    let draft = createLootDraft([type('Apple'), type('Bread')]);
    draft = setLootType(draft, { ...type('Apple'), nominal: 20 });
    draft = removeLootType(draft, 'Bread');
    expect(applyLootDraft(draft).map((entry) => entry.name)).toEqual(['Apple']);
    expect(lootDirtyCount(draft)).toBe(2);
    expect(applyLootDraft(discardLootDraft(draft)).map((entry) => entry.name)).toEqual(['Apple', 'Bread']);
  });

  it('builds a save payload and renames with remove plus set', () => {
    let draft = createLootDraft([type('Apple')]);
    draft = renameLootType(draft, 'Apple', type('Golden Apple'));
    expect(lootSave(draft, 'db/types.xml', 'rev-1')).toEqual({ path: 'db/types.xml', revision: 'rev-1', set: [type('Golden Apple')], remove: ['Apple'] });
  });

  it('keeps the other edits of a rename', () => {
    let draft = createLootDraft([type('Apple')]);
    draft = renameLootType(draft, 'Apple', { ...type('Golden Apple'), nominal: 99 });
    expect(applyLootDraft(draft)).toEqual([{ ...type('Golden Apple'), nominal: 99 }]);
    expect(lootSave(draft, 'db/types.xml', 'rev-1').remove).toEqual(['Apple']);
  });

  it('keeps the pending changes on a file that changed elsewhere', () => {
    let draft = createLootDraft([type('Apple'), type('Bread'), type('Corn'), type('Fish')]);
    draft = setLootType(draft, type('Apple', 20));
    draft = setLootType(draft, type('Bread', 5));
    draft = removeLootType(removeLootType(draft, 'Corn'), 'Fish');
    // Elsewhere: Bread got the same value, Corn is gone, Egg is new.
    const rebased = rebaseLootDraft(draft, [type('Apple', 15), type('Bread', 5), type('Egg'), type('Fish')]);
    expect(applyLootDraft(rebased)).toEqual([type('Apple', 20), type('Bread', 5), type('Egg')]);
    expect(lootSave(rebased, 'db/types.xml', 'rev-2')).toEqual({ path: 'db/types.xml', revision: 'rev-2', set: [type('Apple', 20)], remove: ['Fish'] });
  });

  it('validates numbers and reports min as a warning', () => {
    const invalid = validateLootType({ ...type('Apple'), min: 20, nominal: 10, quantmin: 5, quantmax: 2 });
    expect(invalid.errors).toContain('Quantmin cannot be greater than quantmax');
    expect(invalid.warnings).toContain('Min is greater than nominal');
    expect(validateLootType({ ...type('Bad<Name') }).errors).toContain('Name cannot contain quotes, angle brackets or ampersands');
  });
});
