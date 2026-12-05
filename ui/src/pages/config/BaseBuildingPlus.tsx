import { ChestIcon } from '../../icons';
import { ModSettingsCard } from './ModSettingsCard';

/** The BaseBuildingPlus module: its settings file, without the cement mixer positions (Files). */
export function BaseBuildingPlus() {
  return <ModSettingsCard module="bbp" card="settings" title="Base building" icon={ChestIcon} />;
}
