import { describe, expect, it } from 'vitest';
import type { ContentConfig, ModRef, WorkshopItem } from '../../../../src/shared/types';
import { withRequirements, type Resolve } from './requirements';

const item = (id: string, name: string, requires: string[] = []): WorkshopItem => ({
  id,
  title: `Title ${name}`,
  name,
  requires: requires.map((required) => ({ id: required, title: `Title of ${required}` })),
});

const content = (mods: ModRef[] = [], serverMods: ModRef[] = []) => ({ mods, serverMods }) as unknown as ContentConfig;

/** Resolves from a fixed catalogue; an unknown id fails like the Workshop would. */
const catalogue =
  (...items: WorkshopItem[]): Resolve =>
  async (input) => {
    const found = items.find((candidate) => candidate.id === input);
    if (!found) throw new Error(`${input} not found`);
    return [found];
  };

describe('withRequirements', () => {
  it('puts each requirement before the mod that needs it, depth first', async () => {
    const resolve = catalogue(item('1', 'expansion', ['2']), item('2', 'dabs', ['3']), item('3', 'cf'));
    const { added, failed } = await withRequirements('1', content(), resolve);
    expect(added.map(({ mod, required }) => [mod.id, required])).toEqual([
      ['3', true],
      ['2', true],
      ['1', false],
    ]);
    expect(added[2]!.mod).toEqual({ id: '1', name: 'expansion', title: 'Title expansion', requires: ['2'] });
    expect(added[0]!.mod).not.toHaveProperty('requires');
    expect(failed).toEqual([]);
  });

  it('leaves out what is already in either list, and a requirement shared by two mods once', async () => {
    const resolve = catalogue(item('1', 'a', ['3', '4']), item('2', 'b', ['3']), item('3', 'c'), item('4', 'd'));
    const both: Resolve = async (input) => (input === 'both' ? [...(await resolve('1')), ...(await resolve('2'))] : resolve(input));
    const existing = content([], [{ id: '4', name: 'd' } as ModRef]);
    const { added } = await withRequirements('both', existing, both);
    expect(added.map(({ mod }) => mod.id)).toEqual(['3', '1', '2']);
  });

  it('gives a mod whose folder name is taken a name with its id', async () => {
    const { added } = await withRequirements('9', content([{ id: '5', name: 'cf' } as ModRef]), catalogue(item('9', 'cf')));
    expect(added[0]!.mod.name).toBe('cf-9');
  });

  it('reports a requirement that cannot be resolved and adds the mod anyway', async () => {
    const { added, failed } = await withRequirements('1', content(), catalogue(item('1', 'a', ['404'])));
    expect(added.map(({ mod }) => mod.id)).toEqual(['1']);
    expect(failed).toEqual(['Title of 404: 404 not found']);
  });

  it('fails when everything is in the list already', async () => {
    await expect(withRequirements('1', content([{ id: '1', name: 'a' } as ModRef]), catalogue(item('1', 'a')))).rejects.toThrow(
      'Already in the list: Title a',
    );
  });
});
