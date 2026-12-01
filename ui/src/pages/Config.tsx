import type { ComponentType } from 'react';
import { BackupsIcon, BellIcon, ChestIcon, DownloadIcon, FileTreeIcon, GamepadIcon, KeyIcon, RestartIcon, type Icon } from '../icons';
import { useRoute } from '../navigation';
import { Accounts } from './config/Accounts';
import { Economy } from './config/Economy';
import { Files } from './config/Files';
import { GameSettings } from './config/GameSettings';
import { BackupsAndLogs, Notifications, Restarts, Updates } from './config/Instance';

interface Section {
  id: string;
  label: string;
  /** The same icon heads the section's cards */
  icon: Icon;
  component: ComponentType;
}

/** How the server runs first, then the files of the content that config packages carry. */
const GROUPS: { label: string; sections: Section[] }[] = [
  {
    label: 'Server',
    sections: [
      { id: 'game', label: 'Game settings', icon: GamepadIcon, component: GameSettings },
      { id: 'restarts', label: 'Restarts', icon: RestartIcon, component: Restarts },
      { id: 'updates', label: 'Updates', icon: DownloadIcon, component: Updates },
      { id: 'backups', label: 'Backups and logs', icon: BackupsIcon, component: BackupsAndLogs },
      { id: 'notifications', label: 'Notifications', icon: BellIcon, component: Notifications },
      { id: 'accounts', label: 'Accounts', icon: KeyIcon, component: Accounts },
    ],
  },
  {
    label: 'Content',
    sections: [
      { id: 'files', label: 'Files', icon: FileTreeIcon, component: Files },
      { id: 'economy', label: 'Economy', icon: ChestIcon, component: Economy },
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
