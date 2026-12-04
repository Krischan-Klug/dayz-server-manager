import { LiveIcon, LogFileIcon } from '../icons';
import { Sections, type SectionGroup } from '../sections';
import { Live } from './console/Live';
import { LogFiles } from './console/LogFiles';
import './Console.css';

const GROUPS: SectionGroup[] = [
  {
    sections: [
      { id: 'live', label: 'Live', icon: LiveIcon, component: Live },
      { id: 'files', label: 'Log files', icon: LogFileIcon, component: LogFiles },
    ],
  },
];

export function Console() {
  return <Sections page="console" name="Console" groups={GROUPS} />;
}
