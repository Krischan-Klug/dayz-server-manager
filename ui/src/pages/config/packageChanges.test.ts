import { describe, expect, it } from 'vitest';
import type { FileChange } from '../../../../src/shared/types';
import { groupChanges, summaryOf } from './packageChanges';

const change = (path: string, kind: FileChange['kind'] = 'changed'): FileChange => ({ path, kind });
const shape = (groups: ReturnType<typeof groupChanges>['mission']) => groups.map(({ name, files }) => [name, ...files.map((file) => file.label)]);

describe('groupChanges', () => {
  const gameFiles = ['cfgweather.xml', 'db', 'init.c'];

  it("lists a mission's files as the game's own, one group per added folder and per mod, and loose files last", () => {
    const { mission, profiles } = groupChanges({
      gameFiles,
      files: [
        change('mpmissions/m/Darkness.json'),
        change('mpmissions/m/cfgweather.xml'),
        change('mpmissions/m/db/types.xml'),
        change('mpmissions/m/expansion/traderzones/Corazol.json'),
        change('mpmissions/m/init.c'),
        change('mpmissions/m/misc/vanilla.xml'),
        change('mpmissions/m/mods/sahrani/types.xml'),
        change('mpmissions/m/mods/zeta/deep/events.xml'),
      ],
    });
    expect(shape(mission)).toEqual([
      ['DayZ', 'cfgweather.xml', 'db/types.xml', 'init.c'],
      ['expansion/', 'traderzones/Corazol.json'],
      ['misc/', 'vanilla.xml'],
      ['mods/sahrani/', 'types.xml'],
      ['mods/zeta/', 'deep/events.xml'],
      ['Other', 'Darkness.json'],
    ]);
    expect(profiles).toEqual([]);
  });

  it('lists profiles/ by folder, whatever the folders are called', () => {
    const { mission, profiles } = groupChanges({
      gameFiles,
      files: [change('profiles/ExpansionMod/Market/Helicopters.json'), change('profiles/Teleports.json'), change('profiles/db/own.json'), change('profiles/mods/a/b.json')],
    });
    expect(mission).toEqual([]);
    expect(shape(profiles)).toEqual([
      ['db/', 'own.json'],
      ['ExpansionMod/', 'Market/Helicopters.json'],
      ['mods/', 'a/b.json'],
      ['Other', 'Teleports.json'],
    ]);
  });

  it('groups by folder alone while no stock mission tells what the game ships', () => {
    const { mission } = groupChanges({ gameFiles: [], files: [change('mpmissions/m/db/types.xml'), change('mpmissions/m/init.c'), change('mpmissions/m/mods/loose.xml')] });
    expect(shape(mission)).toEqual([
      ['db/', 'types.xml'],
      ['mods/', 'loose.xml'],
      ['Other', 'init.c'],
    ]);
  });
});

describe('summaryOf', () => {
  it('counts each kind that occurs', () => {
    const [group] = groupChanges({ gameFiles: [], files: [change('profiles/A/a', 'added'), change('profiles/A/b'), change('profiles/A/c'), change('profiles/A/d', 'added')] }).profiles;
    expect(summaryOf(group!)).toBe('2 changed, 2 added');
  });
});
