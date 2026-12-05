import { BackupsIcon, ChestIcon, DownloadIcon, FileTreeIcon, GamepadIcon, HookIcon, KeyIcon, MessageIcon, ModsIcon, RestartIcon, ShieldIcon, TransferIcon } from '../icons';
import { Sections, type SectionGroup } from '../sections';
import { Access } from './config/Access';
import { BaseBuildingPlus } from './config/BaseBuildingPlus';
import { BackupsAndLogs } from './config/BackupsAndLogs';
import { CommunityOnlineTools } from './config/CommunityOnlineTools';
import { Economy } from './config/Economy';
import { Expansion } from './config/Expansion';
import { ExportImport } from './config/ExportImport';
import { Files } from './config/Files';
import { GameSettings } from './config/GameSettings';
import { Hooks } from './config/Hooks';
import { Messages } from './config/Messages';
import { Restarts } from './config/Restarts';
import { Updates } from './config/Updates';
import './Config.css';

/**
 * How the server runs first, then the content: its files, and the config packages that carry it between
 * instances; last the mod modules, each only while its mod is in the mod list.
 */
const GROUPS: SectionGroup[] = [
  {
    label: 'Server',
    sections: [
      { id: 'game', label: 'Game settings', icon: GamepadIcon, component: GameSettings },
      { id: 'restarts', label: 'Restarts', icon: RestartIcon, component: Restarts },
      { id: 'messages', label: 'Messages', icon: MessageIcon, component: Messages },
      { id: 'updates', label: 'Updates', icon: DownloadIcon, component: Updates },
      { id: 'backups', label: 'Backups & logs', icon: BackupsIcon, component: BackupsAndLogs },
      { id: 'hooks', label: 'Hooks', icon: HookIcon, component: Hooks },
      { id: 'access', label: 'Access & permissions', icon: KeyIcon, component: Access, permission: ['users', 'accounts'] },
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
  {
    label: 'Mods',
    sections: [
      { id: 'expansion', label: 'Expansion', icon: ModsIcon, component: Expansion, module: 'expansion' },
      { id: 'cot', label: 'Community Online Tools', icon: ShieldIcon, component: CommunityOnlineTools, module: 'cot' },
      { id: 'bbp', label: 'BaseBuildingPlus', icon: ModsIcon, component: BaseBuildingPlus, module: 'bbp' },
    ],
  },
];

export function Config() {
  return <Sections page="config" name="Config" groups={GROUPS} />;
}
