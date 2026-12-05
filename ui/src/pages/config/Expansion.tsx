import { ChatIcon } from '../../icons';
import { ModSettingsCard } from './ModSettingsCard';

/** The Expansion module: its chat settings. */
export function Expansion() {
  return <ModSettingsCard module="expansion" card="chat" title="Chat" icon={ChatIcon} />;
}
