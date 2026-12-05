import { BanIcon, ContactsIcon, ChatIcon, OnlineIcon, QueueIcon, ShieldIcon } from '../icons';
import { Sections, type SectionGroup } from '../sections';
import { Bans } from './players/Bans';
import { Chat } from './players/Chat';
import { Known } from './players/Known';
import { Online } from './players/Online';
import { Priority } from './players/Priority';
import { Whitelist } from './players/Whitelist';
import './Players.css';

const GROUPS: SectionGroup[] = [
  {
    sections: [
      { id: 'online', label: 'Online', icon: OnlineIcon, component: Online },
      { id: 'chat', label: 'Chat', icon: ChatIcon, component: Chat },
      { id: 'known', label: 'Known players', icon: ContactsIcon, component: Known },
      { id: 'bans', label: 'Bans', icon: BanIcon, component: Bans },
      { id: 'whitelist', label: 'Whitelist', icon: ShieldIcon, component: Whitelist },
      { id: 'priority', label: 'Priority queue', icon: QueueIcon, component: Priority },
    ],
  },
];

export function Players() {
  return <Sections page="players" name="Players" groups={GROUPS} />;
}
