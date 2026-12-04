import type { ComponentType } from 'react';
import { can, type Permission } from '../../src/shared/roles';
import { NotAllowed } from './components';
import type { Icon } from './icons';
import { useRoute } from './navigation';
import { useUser } from './session';

interface Section {
  id: string;
  label: string;
  /** In front of the label in the navigation */
  icon: Icon;
  component: ComponentType;
  /** Shown only to roles with this permission beyond the page's own; of several, one is enough */
  permission?: Permission | Permission[];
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

/**
 * A page of sections: their navigation on the left, a select on narrow screens, and the section of
 * the route. Sections the user's role does not allow are left out.
 */
export function Sections({ page, name, groups: allGroups }: SectionsProps) {
  const [, id] = useRoute();
  const { role } = useUser();
  const allowed = (section: Section) => !section.permission || [section.permission].flat().some((permission) => can(role, permission));
  const groups = allGroups.map((group) => ({ ...group, sections: group.sections.filter(allowed) })).filter((group) => group.sections.length > 0);
  const all = groups.flatMap((group) => group.sections);
  const section = all.find((candidate) => candidate.id === id) ?? all[0]!;
  const forbidden = allGroups.some((group) => group.sections.some((candidate) => candidate.id === id && !allowed(candidate)));
  const Section = forbidden ? NotAllowed : section.component;

  return (
    <div className="sectioned">
      <nav className="subnav" aria-label={`${name} sections`}>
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

      {/* Takes the place of the navigation on narrow screens. */}
      <select
        className="subnav-select"
        aria-label={`${name} section`}
        value={section.id}
        onChange={(event) => (window.location.hash = `#/${page}/${event.target.value}`)}
      >
        {groups.map((group, index) =>
          group.label ? (
            <optgroup key={group.label} label={group.label}>
              {group.sections.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.label}
                </option>
              ))}
            </optgroup>
          ) : (
            group.sections.map((candidate) => (
              <option key={`${index}-${candidate.id}`} value={candidate.id}>
                {candidate.label}
              </option>
            ))
          ),
        )}
      </select>

      <Section key={forbidden ? id : section.id} />
    </div>
  );
}
