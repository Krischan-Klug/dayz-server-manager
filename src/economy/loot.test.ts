import { describe, expect, it } from 'vitest';
import type { LootType } from '../shared/types.js';
import { editTypes, parseLists, parseTypes } from './loot.js';

const FILE = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<types>
\t<!-- weapons -->
\t<type name="AKM">
\t\t<nominal>10</nominal>
\t\t<lifetime>7200</lifetime>
\t\t<restock>1800</restock>
\t\t<min>5</min>
\t\t<quantmin>-1</quantmin>
\t\t<quantmax>-1</quantmax>
\t\t<cost>100</cost>
\t\t<flags count_in_cargo="0" count_in_hoarder="0" count_in_map="1" count_in_player="0" crafted="0" deloot="0"/>
\t\t<category name="weapons"/>
\t\t<usage name="Military"/>
\t\t<usage name="Police"/>
\t\t<value name="Tier3"/>
\t\t<usage user="Custom"/>
\t</type>
\t<type name="Apple">
\t\t<nominal>20</nominal>
\t\t<flags count_in_cargo="1" crafted="1"/>
\t</type>
\t<!-- <type name="Hidden"><nominal>9</nominal></type> -->
\t<type name="Bandage"/>
</types>
`;

const type = (name: string, over: Partial<LootType> = {}): LootType => ({
  name,
  nominal: null,
  lifetime: null,
  restock: null,
  min: null,
  quantmin: null,
  quantmax: null,
  cost: null,
  flags: null,
  category: null,
  usage: [],
  value: [],
  tag: [],
  ...over,
});

describe('parseTypes', () => {
  it('reads the values of each type and skips commented-out ones', () => {
    const { types, duplicates } = parseTypes(FILE);
    expect(types.map((entry) => entry.name)).toEqual(['AKM', 'Apple', 'Bandage']);
    expect(duplicates).toEqual([]);
    expect(types[0]).toEqual({
      name: 'AKM',
      nominal: 10,
      lifetime: 7200,
      restock: 1800,
      min: 5,
      quantmin: -1,
      quantmax: -1,
      cost: 100,
      flags: { countInCargo: false, countInHoarder: false, countInMap: true, countInPlayer: false, crafted: false, deloot: false },
      category: 'weapons',
      usage: ['Military', 'Police'],
      value: ['Tier3'],
      tag: [],
    });
    // A missing flag attribute counts as off; nothing set is null.
    expect(types[1]!.flags).toEqual({ countInCargo: true, countInHoarder: false, countInMap: false, countInPlayer: false, crafted: true, deloot: false });
    expect(types[2]).toEqual(type('Bandage'));
  });

  it('lets the last of several types with one name count and reports the name', () => {
    const xml = '<types><type name="A"><nominal>1</nominal></type><type name="B"/><type name="A"><nominal>2</nominal></type></types>';
    const { types, duplicates } = parseTypes(xml);
    expect(types.map((entry) => [entry.name, entry.nominal])).toEqual([['B', null], ['A', 2]]);
    expect(duplicates).toEqual(['A']);
  });
});

describe('editTypes', () => {
  it('changes nothing in the file but the types it is given', () => {
    const apple = parseTypes(FILE).types[1]!;
    const next = editTypes(FILE, [{ ...apple, nominal: 30, category: 'food', usage: ['Farm'] }], []);
    expect(next).toBe(
      FILE.replace(
        '\t<type name="Apple">\n\t\t<nominal>20</nominal>\n\t\t<flags count_in_cargo="1" crafted="1"/>\n\t</type>',
        [
          '\t<type name="Apple">',
          '\t\t<nominal>30</nominal>',
          '\t\t<flags count_in_cargo="1" count_in_hoarder="0" count_in_map="0" count_in_player="0" crafted="1" deloot="0"/>',
          '\t\t<category name="food"/>',
          '\t\t<usage name="Farm"/>',
          '\t</type>',
        ].join('\n'),
      ),
    );
    // Round trip: what was written reads back as it was given.
    expect(parseTypes(next).types[1]).toMatchObject({ nominal: 30, category: 'food', usage: ['Farm'] });
  });

  it('keeps what it does not know inside an edited type', () => {
    const akm = parseTypes(FILE).types[0]!;
    const next = editTypes(FILE, [{ ...akm, nominal: 11, usage: ['Military'] }], []);
    expect(next).toContain('<usage user="Custom"/>');
    expect(next).toContain('<nominal>11</nominal>');
    expect(next).not.toContain('Police');
  });

  it('omits what is cleared', () => {
    const akm = parseTypes(FILE).types[0]!;
    const next = editTypes(FILE, [{ ...akm, cost: null, flags: null, category: null, value: [] }], []);
    const body = next.slice(next.indexOf('name="AKM"'), next.indexOf('name="Apple"'));
    expect(body).not.toMatch(/<cost>|<flags|<category|<value/);
  });

  it('adds new types before the closing tag and removes types with their line', () => {
    const next = editTypes(FILE, [type('Rope', { nominal: 5 })], ['Bandage', 'Apple']);
    expect(next).not.toContain('Bandage');
    expect(next).not.toContain('Apple');
    expect(next.endsWith('\t<type name="Rope">\n\t\t<nominal>5</nominal>\n\t</type>\n</types>\n')).toBe(true);
    expect(next).toContain('<!-- <type name="Hidden">');
    expect(next).toContain('\t<!-- weapons -->\n\t<type name="AKM">');
  });

  it('writes the line ends the file uses', () => {
    const next = editTypes(FILE.replaceAll('\n', '\r\n'), [type('Rope', { nominal: 5 })], []);
    expect(next).not.toMatch(/[^\r]\n/);
    expect(next).toContain('\t<type name="Rope">\r\n\t\t<nominal>5</nominal>\r\n\t</type>\r\n</types>');
  });

  it('edits the last of several types with one name and leaves the others', () => {
    const xml = '<types>\n<type name="A"><nominal>1</nominal></type>\n<type name="A"><nominal>2</nominal></type>\n</types>\n';
    const next = editTypes(xml, [type('A', { nominal: 9 })], []);
    expect(next.startsWith('<types>\n<type name="A"><nominal>1</nominal></type>\n<type name="A">')).toBe(true);
    expect(parseTypes(next).types[0]!.nominal).toBe(9);
  });

  it('refuses to set and remove the same name, and a file that is no types file', () => {
    expect(() => editTypes(FILE, [type('Apple')], ['Apple'])).toThrow('set and removed');
    expect(() => editTypes('<types>', [type('Rope')], [])).toThrow('no <types> root');
  });
});

describe('parseLists', () => {
  it('lists the names the limits file defines, sorted, without commented-out ones', () => {
    const xml = `<lists>
      <categories><category name="weapons"/><category name="food"/></categories>
      <tags><tag name="floor"/></tags>
      <usageflags><usage name="Military"/><!-- <usage name="Old"/> --></usageflags>
      <valueflags><value name="Tier1"/><value name="Tier2"/></valueflags>
    </lists>`;
    expect(parseLists(xml)).toEqual({ categories: ['food', 'weapons'], usages: ['Military'], values: ['Tier1', 'Tier2'], tags: ['floor'] });
  });
});
