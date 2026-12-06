import { useEffect, useRef, type ComponentType } from 'react';
import type { ModuleId } from '../../src/shared/modules';
import { can, type Permission, type Role } from '../../src/shared/roles';
import { NotAllowed } from './components';
import type { Icon } from './icons';
import { useRoute } from './navigation';
import { useUser } from './session';
import { useStatusOf } from './status';

const NO_MODULES: ModuleId[] = [];

export interface Section {
  id: string;
  label: string;
  /** In front of the label in the navigation */
  icon: Icon;
  component: ComponentType;
  /** Shown only to roles with this permission beyond the page's own; of several, one is enough */
  permission?: Permission | Permission[];
  /** Shown only while this mod module is active, its mod in the mod list */
  module?: ModuleId;
}

export interface SectionGroup {
  /** Shown above the group; a page with one group goes without */
  label?: string;
  sections: Section[];
}

interface SectionsProps {
  /** The page: `config` for `#/config/<section>` */
  page: string;
  /** The page's name, for the navigation's accessible name */
  name: string;
  groups: SectionGroup[];
}

/** Whether a role may see a section; of several permissions, one is enough. */
const allowedFor = (role: Role, section: Section) => !section.permission || [section.permission].flat().some((permission) => can(role, permission));

/** The groups as the navigation shows them: the sections the role allows and whose module is active, and no empty group. */
export function visibleGroups(groups: SectionGroup[], role: Role, modules: readonly ModuleId[]): SectionGroup[] {
  const shown = (section: Section) => allowedFor(role, section) && (!section.module || modules.includes(section.module));
  return groups.map((group) => ({ ...group, sections: group.sections.filter(shown) })).filter((group) => group.sections.length > 0);
}

/**
 * A page of sections: their navigation on the left, as a row of tabs above in a narrow window, and
 * the section of the route. Sections the user's role does not allow, and those of a mod module
 * that is not active, are left out; an inactive module's address shows the first section.
 */
export function Sections({ page, name, groups: allGroups }: SectionsProps) {
  const [, id] = useRoute();
  const { role } = useUser();
  const modules = useStatusOf(({ status }) => status?.modules ?? NO_MODULES);
  const groups = visibleGroups(allGroups, role, modules);
  const all = groups.flatMap((group) => group.sections);
  const section = all.find((candidate) => candidate.id === id) ?? all[0]!;
  const forbidden = allGroups.some((group) => group.sections.some((candidate) => candidate.id === id && !allowedFor(role, candidate)));
  const Section = forbidden ? NotAllowed : section.component;
  const nav = useRef<HTMLElement>(null);

  // The row of tabs scrolls sideways: the current one stays in sight.
  useEffect(() => {
    nav.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [section.id]);

  return (
    <div className="sectioned">
      <nav className="subnav" aria-label={`${name} sections`} ref={nav}>
        {groups.map((group, index) => (
          <div key={group.label ?? index} className="stack hairline">
            {group.label && <span className="subnav-label group-label">{group.label}</span>}
            {group.sections.map((candidate) => (
              <a
                key={candidate.id}
                href={`#/${page}/${candidate.id}`}
                className={candidate === section && !forbidden ? 'active' : ''}
                aria-current={candidate === section && !forbidden ? 'page' : undefined}
              >
                <candidate.icon />
                {candidate.label}
              </a>
            ))}
          </div>
        ))}
      </nav>

      <Section key={forbidden ? id : section.id} />
    </div>
  );
}
