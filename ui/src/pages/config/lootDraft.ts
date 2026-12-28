import type { LootSave, LootType } from '../../../../src/shared/types';

export interface LootDraft {
  /** The file as it was loaded. */
  base: LootType[];
  /** Pending replacements and additions, keyed by their current name. */
  set: Record<string, LootType>;
  /** Names removed from the loaded file. */
  removed: Set<string>;
}

export interface LootValidation {
  errors: string[];
  warnings: string[];
}

const cloneFlags = (flags: LootType['flags']) => (flags ? { ...flags } : null);
const cloneType = (type: LootType): LootType => ({ ...type, flags: cloneFlags(type.flags), usage: [...type.usage], value: [...type.value], tag: [...type.tag] });
const equal = (a: LootType, b: LootType) => JSON.stringify(a) === JSON.stringify(b);

export function createLootDraft(types: LootType[]): LootDraft {
  return { base: types.map(cloneType), set: {}, removed: new Set() };
}

export function applyLootDraft(draft: LootDraft): LootType[] {
  const result = draft.base.filter((type) => !draft.removed.has(type.name)).map((type) => draft.set[type.name] ?? type);
  const existing = new Set(result.map((type) => type.name));
  for (const type of Object.values(draft.set)) if (!existing.has(type.name) && !draft.removed.has(type.name)) result.push(type);
  return result.map(cloneType);
}
/** Whether this type differs from the loaded file, including a pending removal. */
export function isLootTypeChanged(draft: LootDraft, type: LootType): boolean {
  if (draft.removed.has(type.name)) return true;
  const replacement = draft.set[type.name];
  if (!replacement) return false;
  const original = draft.base.find((base) => base.name === type.name);
  return !original || !equal(replacement, original);
}

export function setLootType(draft: LootDraft, type: LootType): LootDraft {
  const next = { base: draft.base, set: { ...draft.set }, removed: new Set(draft.removed) };
  const original = next.base.find((candidate) => candidate.name === type.name);
  const value = cloneType(type);
  if (original && equal(original, value)) delete next.set[type.name];
  else next.set[type.name] = value;
  next.removed.delete(type.name);
  return next;
}

export function removeLootType(draft: LootDraft, name: string): LootDraft {
  const next = { base: draft.base, set: { ...draft.set }, removed: new Set(draft.removed) };
  const exists = next.base.some((type) => type.name === name);
  delete next.set[name];
  if (exists) next.removed.add(name);
  return next;
}

/** Replaces the type `from` by `renamed` (its new name and values) by the save contract's remove + set operation. */
export function renameLootType(draft: LootDraft, from: string, renamed: LootType): LootDraft {
  return setLootType(removeLootType(draft, from), renamed);
}

/** The pending changes on top of the file as it is now; a change it already holds is no longer pending. */
export function rebaseLootDraft(draft: LootDraft, types: LootType[]): LootDraft {
  const kept = [...draft.removed].filter((name) => types.some((type) => type.name === name));
  const next: LootDraft = { ...createLootDraft(types), removed: new Set(kept) };
  return Object.values(draft.set).reduce(setLootType, next);
}

export function discardLootDraft(draft: LootDraft): LootDraft {
  return createLootDraft(draft.base);
}

export function lootSave(draft: LootDraft, path: string, revision: string): LootSave {
  return { path, revision, set: Object.values(draft.set).map(cloneType), remove: [...draft.removed] };
}

/** Number of distinct names in the pending save. */
export function lootDirtyCount(draft: LootDraft): number {
  return new Set([...Object.keys(draft.set), ...draft.removed]).size;
}

const numberFields: (keyof LootType)[] = ['nominal', 'min', 'lifetime', 'restock', 'quantmin', 'quantmax', 'cost'];

export function validateLootType(type: LootType): LootValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!type.name.trim()) errors.push('Name is required');
  if (/[<>&"']/.test(type.name)) errors.push('Name cannot contain quotes, angle brackets or ampersands');
  for (const key of numberFields) {
    const value = type[key] as number | null;
    if (value === null) continue;
    if (!Number.isInteger(value)) errors.push(`${key} must be a whole number`);
    else if (value < 0 && key !== 'quantmin' && key !== 'quantmax') errors.push(`${key} must be at least 0`);
    else if (value < -1 && (key === 'quantmin' || key === 'quantmax')) errors.push(`${key} must be at least -1`);
  }
  if (type.quantmin !== null && type.quantmax !== null && type.quantmin !== -1 && type.quantmax !== -1 && type.quantmin > type.quantmax) {
    errors.push('Quantmin cannot be greater than quantmax');
  }
  if (type.min !== null && type.nominal !== null && type.min > type.nominal) warnings.push('Min is greater than nominal');
  return { errors, warnings };
}

export const isValidLootType = (type: LootType) => validateLootType(type).errors.length === 0;
