import { MODULE_IDS, MODULES, type ModuleId } from '../../../../../src/shared/modules';
import { ModsIcon, ShieldIcon, type Icon } from '../../../icons';
import type { Section } from '../../../sections';
import { CotAdmins } from './cot/Admins';
import { ModTab, type CustomPage } from './ModTab';

/** How a module's tab under Config → Mods looks: its icon, and what it shows besides or instead of settings. */
interface ModuleTab {
  icon: Icon;
  /** `false` for a module without settings (see its `ModuleDefinition`) */
  settings?: false;
  /** Pages of its own, after the settings */
  custom?: CustomPage[];
}

/** One entry per module: a module the compiler finds missing here has no tab. */
const TABS: Record<ModuleId, ModuleTab> = {
  expansion: { icon: ModsIcon },
  cot: { icon: ShieldIcon, settings: false, custom: [{ id: 'admins', title: 'Admins', component: CotAdmins }] },
  bbp: { icon: ModsIcon },
};

/** A tab for every module, in the order of `MODULES`, each shown only while its mod is in the mod list. */
export const MODULE_SECTIONS: Section[] = MODULE_IDS.map((module) => {
  const { icon, settings = true, custom } = TABS[module];
  function ModuleTab() {
    return <ModTab module={module} settings={settings} custom={custom} />;
  }
  return { id: module, label: MODULES[module].title, icon, component: ModuleTab, module };
});
