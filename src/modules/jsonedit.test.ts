import { describe, expect, it } from 'vitest';
import { withValues } from './jsonedit.js';

/** As Expansion writes its files: four spaces, `75.0`, no newline at the end */
const EXPANSION = '{\n    "m_Version": 4,\n    "Chat": 0,\n    "Ratio": 75.0,\n    "Nested": {\n        "Chat": 0\n    },\n    "Words": [],\n    "Text": "a, \\"b\\"]"\n}';

describe('surgical JSON edits', () => {
  it('changes only the named top-level values, every other byte stays', () => {
    const edited = withValues(EXPANSION, { Chat: 1 });
    expect(edited).toBe(EXPANSION.replace('"Chat": 0,', '"Chat": 1,'));
    expect(JSON.parse(edited).Nested.Chat).toBe(0);
  });

  it('keeps the decimal point of a number written with one', () => {
    expect(withValues(EXPANSION, { Ratio: 80 })).toContain('"Ratio": 80.0,');
    expect(withValues(EXPANSION, { Ratio: 80.5 })).toContain('"Ratio": 80.5,');
  });

  it('writes lists in the layout of the file, and empty ones as []', () => {
    const filled = withValues(EXPANSION, { Words: ['Hammer', 'Say "hi"'] });
    expect(filled).toContain('    "Words": [\n        "Hammer",\n        "Say \\"hi\\""\n    ],\n    "Text"');
    expect(withValues(filled, { Words: [] })).toBe(EXPANSION);
    expect(withValues('{\r\n\t"A": []\r\n}', { A: ['x'] })).toBe('{\r\n\t"A": [\r\n\t\t"x"\r\n\t]\r\n}');
    expect(withValues('{"A":[1,2],"B":0}', { A: ['x'], B: 1 })).toBe('{"A":["x"],"B":1}');
  });

  it('changes several values at once and skips strings that look like structure', () => {
    const edited = withValues(EXPANSION, { Words: ['x'], Chat: 1, m_Version: 5 });
    expect(JSON.parse(edited)).toMatchObject({ m_Version: 5, Chat: 1, Words: ['x'], Text: 'a, "b"]' });
  });

  it('refuses keys the file does not have and text that is no JSON object', () => {
    expect(() => withValues(EXPANSION, { Missing: 1 })).toThrow('"Missing" is not in the file');
    expect(() => withValues('[1]', { A: 1 })).toThrow('not a JSON object');
    expect(() => withValues('{"A": }', { A: 1 })).toThrow();
  });
});
