import type { ComponentType } from 'react';
import { useRoute } from '../hooks';
import { Accounts } from './config/Accounts';
import { Economy } from './config/Economy';
import { Files } from './config/Files';
import { GameSettings } from './config/GameSettings';
import { Backups, General, Notifications, Restarts, Updates } from './config/Instance';

interface Section {
  id: string;
  label: string;
  component: ComponentType;
}

/** The instance's own settings first, then the content that config packages carry. */
const GROUPS: { label: string; sections: Section[] }[] = [
  {
    label: 'Instance',
    sections: [
      { id: 'general', label: 'General', component: General },
      { id: 'restarts', label: 'Restarts', component: Restarts },
      { id: 'updates', label: 'Updates', component: Updates },
      { id: 'backups', label: 'Backups', component: Backups },
      { id: 'notifications', label: 'Notifications', component: Notifications },
      { id: 'accounts', label: 'Accounts', component: Accounts },
    ],
  },
  {
    label: 'Content',
    sections: [
      { id: 'game', label: 'Game settings', component: GameSettings },
      { id: 'files', label: 'Files', component: Files },
      { id: 'economy', label: 'Economy', component: Economy },
    ],
  },
];

const SECTIONS = GROUPS.flatMap((group) => group.sections);

export function Config() {
  const [, id] = useRoute();
  const section = SECTIONS.find((candidate) => candidate.id === id) ?? SECTIONS[0]!;
  const Section = section.component;

  return (
    <div className="config">
      <nav className="subnav" aria-label="Config sections">
        {GROUPS.map((group) => (
          <div key={group.label} className="subnav-group">
            <span className="subnav-label">{group.label}</span>
            {group.sections.map((candidate) => (
              <a
                key={candidate.id}
                href={`#/config/${candidate.id}`}
                className={candidate === section ? 'active' : ''}
                aria-current={candidate === section ? 'page' : undefined}
              >
                {candidate.label}
              </a>
            ))}
          </div>
        ))}
      </nav>

      {/* Takes the place of the navigation on narrow screens. */}
      <select
        className="subnav-select"
        aria-label="Config section"
        value={section.id}
        onChange={(event) => (window.location.hash = `#/config/${event.target.value}`)}
      >
        {GROUPS.map((group) => (
          <optgroup key={group.label} label={group.label}>
            {group.sections.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>

      <Section key={section.id} />
    </div>
  );
}
