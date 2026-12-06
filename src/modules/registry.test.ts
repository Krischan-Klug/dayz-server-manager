import { describe, expect, it } from 'vitest';
import { MODULE_IDS } from '../shared/modules.js';
import { chatFormats, MODULE_ROUTES } from './registry.js';

describe('the module registry', () => {
  it('has the routes of every module and the settings routes', () => {
    expect(MODULE_ROUTES.length).toBeGreaterThan(1);
  });

  it('reads chat only for active modules that have a format', () => {
    expect(chatFormats([]).length).toBe(0);
    expect(chatFormats(MODULE_IDS).map((format) => format.module)).toEqual(['expansion']);
    expect(chatFormats(['cot', 'bbp'])).toEqual([]);
  });
});
