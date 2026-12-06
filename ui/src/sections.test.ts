import { describe, expect, it, vi } from 'vitest';
import { visibleGroups, type SectionGroup } from './sections';

// The navigation follows the browser's address, which the tests do not have.
vi.mock('./navigation', () => ({ useRoute: () => [] }));

const Page = () => null;
const icon = Page as unknown as SectionGroup['sections'][number]['icon'];
const GROUPS: SectionGroup[] = [
  {
    label: 'Server',
    sections: [
      { id: 'game', label: 'Game', icon, component: Page },
      { id: 'access', label: 'Access', icon, component: Page, permission: ['users', 'accounts'] },
    ],
  },
  {
    label: 'Mods',
    sections: [
      { id: 'expansion', label: 'Expansion', icon, component: Page, module: 'expansion' },
      { id: 'bbp', label: 'BaseBuildingPlus', icon, component: Page, module: 'bbp' },
    ],
  },
];

const ids = (groups: SectionGroup[]) => groups.map((group) => [group.label, group.sections.map((section) => section.id)]);

describe('visible sections', () => {
  it('shows the sections of active modules only, and no empty group', () => {
    expect(ids(visibleGroups(GROUPS, 'owner', ['bbp']))).toEqual([
      ['Server', ['game', 'access']],
      ['Mods', ['bbp']],
    ]);
    expect(ids(visibleGroups(GROUPS, 'owner', []))).toEqual([['Server', ['game', 'access']]]);
  });

  it('leaves out what the role does not allow', () => {
    expect(ids(visibleGroups(GROUPS, 'admin', ['expansion', 'bbp']))).toEqual([
      ['Server', ['game']],
      ['Mods', ['expansion', 'bbp']],
    ]);
  });
});
