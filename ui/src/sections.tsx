import type { ComponentType } from 'react';
import type { Icon } from './icons';
import { useRoute } from './navigation';

export interface Section {
  id: string;
  label: string;
  /** The same icon heads the section's cards */
  icon: Icon;
  component: ComponentType;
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

/** A page of sections: their navigation on the left, a select on narrow screens, and the section of the route. */
export function Sections({ page, name, groups }: SectionsProps) {
  const [, id] = useRoute();
  const all = groups.flatMap((group) => group.sections);
  const section = all.find((candidate) => candidate.id === id) ?? all[0]!;
  const Section = section.component;

  return (
    <div className="sectioned">
      <nav className="subnav" aria-label={`${name} sections`}>
        {groups.map((group, index) => (
          <div key={group.label ?? index} className="subnav-group">
            {group.label && <span className="subnav-label">{group.label}</span>}
            {group.sections.map((candidate) => (
              <a
                key={candidate.id}
                href={`#/${page}/${candidate.id}`}
                className={candidate === section ? 'active' : ''}
                aria-current={candidate === section ? 'page' : undefined}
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

      <Section key={section.id} />
    </div>
  );
}
