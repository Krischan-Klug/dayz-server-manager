import { BackupsIcon, ChestIcon, DownloadIcon, FileTreeIcon, GamepadIcon, HookIcon, KeyIcon, MessageIcon, RestartIcon, TransferIcon, UserListIcon } from '../icons';
import { Sections, type SectionGroup } from '../sections';
import { Accounts } from './config/Accounts';
import { BackupsAndLogs } from './config/BackupsAndLogs';
import { Economy } from './config/Economy';
import { ExportImport } from './config/ExportImport';
import { Files } from './config/Files';
import { GameSettings } from './config/GameSettings';
import { Hooks } from './config/Hooks';
import { Messages } from './config/Messages';
import { Restarts } from './config/Restarts';
import { Updates } from './config/Updates';
import { Users } from './config/Users';
import './Config.css';

/** How the server runs first, then the content: its files, and the config packages that carry it between instances. */
const GROUPS: SectionGroup[] = [
  {
    label: 'Server',
    sections: [
      { id: 'game', label: 'Game settings', icon: GamepadIcon, component: GameSettings },
      { id: 'restarts', label: 'Restarts', icon: RestartIcon, component: Restarts },
      { id: 'messages', label: 'Messages', icon: MessageIcon, component: Messages },
      { id: 'updates', label: 'Updates', icon: DownloadIcon, component: Updates },
      { id: 'backups', label: 'Backups and logs', icon: BackupsIcon, component: BackupsAndLogs },
      { id: 'hooks', label: 'Hooks', icon: HookIcon, component: Hooks },
      { id: 'accounts', label: 'Accounts', icon: KeyIcon, component: Accounts, permission: 'accounts' },
      { id: 'users', label: 'Users', icon: UserListIcon, component: Users, permission: 'users' },
    ],
  },
  {
    label: 'Content',
    sections: [
      { id: 'files', label: 'Files', icon: FileTreeIcon, component: Files },
      { id: 'economy', label: 'Economy', icon: ChestIcon, component: Economy },
      { id: 'export-import', label: 'Export / Import', icon: TransferIcon, component: ExportImport, permission: 'data' },
    ],
  },
];

export function Config() {
  return <Sections page="config" name="Config" groups={GROUPS} />;
}
