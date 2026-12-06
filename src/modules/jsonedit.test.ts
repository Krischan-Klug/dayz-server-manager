import { describe, expect, it } from 'vitest';
import { withChanges } from './jsonedit.js';

/** As Expansion writes its files: four spaces, `75.0`, no newline at the end */
const EXPANSION =
  '{\n    "m_Version": 4,\n    "Chat": 0,\n    "Ratio": 75.0,\n    "Nested": {\n        "Chat": 0,\n        "Deep": [\n            1,\n            2.5\n        ]\n    },\n    "Words": [],\n    "Text": "a, \\"b\\"]",\n    "Items": [\n        {\n            "Name": "A",\n            "Sell": -1.0,\n            "Stock": 5\n        }\n    ]\n}';

const set = (text: string, path: (string | number)[], value: unknown) => withChanges(text, [{ path, value }]);

describe('surgical JSON edits', () => {
  it('changes only the value at a path, every other byte stays', () => {
    expect(set(EXPANSION, ['Chat'], 1)).toBe(EXPANSION.replace('"Chat": 0,\n    "Ratio"', '"Chat": 1,\n    "Ratio"'));
    expect(set(EXPANSION, ['Nested', 'Chat'], 1)).toBe(EXPANSION.replace('"Chat": 0,\n        "Deep"', '"Chat": 1,\n        "Deep"'));
    expect(set(EXPANSION, ['Nested', 'Deep', 1], 3)).toBe(EXPANSION.replace('2.5', '3'));
    expect(set(EXPANSION, ['Text'], 'x')).toBe(EXPANSION.replace('"a, \\"b\\"]"', '"x"'));
  });

  it('keeps the decimal point of a number written with one', () => {
    expect(set(EXPANSION, ['Ratio'], 80)).toContain('"Ratio": 80.0,');
    expect(set(EXPANSION, ['Ratio'], 80.5)).toContain('"Ratio": 80.5,');
  });

  it('writes new lists and objects in the layout of the file, and empty ones as []', () => {
    const filled = set(EXPANSION, ['Words'], ['Hammer', 'Say "hi"']);
    expect(filled).toContain('    "Words": [\n        "Hammer",\n        "Say \\"hi\\""\n    ],\n    "Text"');
    expect(set(filled, ['Words'], [])).toBe(EXPANSION);
    expect(set('{\r\n\t"A": []\r\n}', ['A'], ['x'])).toBe('{\r\n\t"A": [\r\n\t\t"x"\r\n\t]\r\n}');
    expect(set('{"A":[1,2],"B":0}', ['A'], ['x'])).toBe('{"A":["x"],"B":0}');
    expect(set('{"A": {"B": 1}}', ['A'], { B: 1, C: [true] })).toBe('{"A": {"B": 1,"C": [true]}}');
  });

  it('changes a table where it differs, and writes added rows like the others (75.0)', () => {
    const row = { Name: 'A', Sell: -1, Stock: 5 };
    // One cell changed: only that number, which keeps its point.
    expect(set(EXPANSION, ['Items'], [{ ...row, Sell: 50 }])).toBe(EXPANSION.replace('-1.0', '50.0'));
    const added = set(EXPANSION, ['Items'], [row, { Name: 'B', Sell: 2, Stock: 0 }]);
    expect(added.endsWith('            "Stock": 5\n        },\n        {\n            "Name": "B",\n            "Sell": 2.0,\n            "Stock": 0\n        }\n    ]\n}')).toBe(true);
    expect(JSON.parse(added).Items).toHaveLength(2);
    // Removed again: the text is as before.
    expect(set(added, ['Items'], [row])).toBe(EXPANSION);
  });

  it('changes several paths at once and skips strings that look like structure', () => {
    const edited = withChanges(EXPANSION, [
      { path: ['Words'], value: ['x'] },
      { path: ['Chat'], value: 1 },
      { path: ['Items', 0, 'Name'], value: 'B' },
    ]);
    expect(JSON.parse(edited)).toMatchObject({ Chat: 1, Words: ['x'], Text: 'a, "b"]', Items: [{ Name: 'B', Sell: -1 }] });
  });

  it('reads a key given twice as JSON.parse does, the last one', () => {
    expect(set('{"A": 1, "A": 2}', ['A'], 3)).toBe('{"A": 1, "A": 3}');
  });

  it('keeps a byte order mark', () => {
    expect(set('﻿{"A": 1}', ['A'], 2)).toBe('﻿{"A": 2}');
  });

  it('refuses paths the file does not have and text that is no JSON', () => {
    expect(() => set(EXPANSION, ['Missing'], 1)).toThrow('Missing is not in the file');
    expect(() => set(EXPANSION, ['Items', 3, 'Name'], 1)).toThrow('Items.3.Name is not in the file');
    expect(() => set('{"A": }', ['A'], 1)).toThrow();
  });
});
