import { settingValue, withSetting } from '../../../../src/shared/settings';
import type { ContentConfig } from '../../../../src/shared/types';
import { useAction } from '../../async';
import { Field, Fields, FormSection, NumberInput, numberError, Toggle } from '../../components';
import { LogFileIcon } from '../../icons';
import { hasFlag, withFlag } from '../../launch';
import { ConfigLoading } from '../../session';
import { useContentForm, useInstanceForm, type FormSpec, type Problems } from './form';
import { SettingsForm } from './SettingsForm';

const ADMIN_LOG = '-adminlog';
const SERVER_LOG = '-dologs';

interface LaunchForm {
  adminLog: boolean;
  serverLog: boolean;
}

const LAUNCH: FormSpec<LaunchForm> = {
  read: ({ launchArgs }) => ({ adminLog: hasFlag(launchArgs, ADMIN_LOG), serverLog: hasFlag(launchArgs, SERVER_LOG) }),
  write: (form, instance) => ({
    ...instance,
    launchArgs: withFlag(withFlag(instance.launchArgs, ADMIN_LOG, form.adminLog), SERVER_LOG, form.serverLog),
  }),
};

/** serverDZ.cfg switches of the admin log; on is 1, off leaves the entry out. */
const ADMIN_LOG_DETAILS = {
  adminLogPlayerHitsOnly: 'Player hits only',
  adminLogPlacement: 'Placed items',
  adminLogBuildActions: 'Base building',
  adminLogPlayerList: 'Player list every 5 minutes',
};

/** serverDZ.cfg intervals of statistics in the server log, in seconds; empty leaves the entry out. */
const STATISTICS = {
  logAverageFps: 'Average FPS every',
  logMemory: 'Memory every',
  logPlayers: 'Player count every',
};
const MAX_INTERVAL = 3600;

type Entry = keyof typeof ADMIN_LOG_DETAILS | keyof typeof STATISTICS;
const ENTRIES = [...Object.keys(ADMIN_LOG_DETAILS), ...Object.keys(STATISTICS)] as Entry[];

/** Each entry as text, empty while it is absent or 0, which the game takes as off. */
type EntriesForm = Record<Entry, string>;

const readEntries = ({ settings }: ContentConfig) =>
  Object.fromEntries(
    ENTRIES.map((key) => {
      const value = settingValue(settings, key);
      return [key, value === undefined || value === 0 ? '' : String(value)];
    }),
  ) as EntriesForm;

const ENTRIES_SPEC: FormSpec<EntriesForm, ContentConfig> = {
  read: readEntries,
  // Only the entries changed here are written, so an entry the form shows the same way stays as written.
  write: (form, content) => {
    const saved = readEntries(content);
    const settings = ENTRIES.reduce(
      (next, key) => (form[key] === saved[key] ? next : withSetting(next, key, form[key].trim() ? Number(form[key]) : undefined)),
      content.settings,
    );
    return { ...content, settings };
  },
  problems: (form) =>
    Object.fromEntries(
      (Object.keys(STATISTICS) as Entry[]).map((key) => [key, form[key].trim() ? numberError(form[key], 1, MAX_INTERVAL) : undefined]),
    ) as Problems<EntriesForm>,
};

/**
 * The game's logs: the switches are launch arguments of the instance, the details serverDZ.cfg
 * entries of the content. Both take effect at the next start.
 */
export function Logging() {
  const launch = useInstanceForm(LAUNCH);
  const entries = useContentForm(ENTRIES_SPEC);
  const { run, pending } = useAction();
  if (!launch.draft || !entries.draft) return <ConfigLoading />;

  const { adminLog, serverLog } = launch.draft;
  const { draft, problems, patch } = entries;
  const save = () =>
    run(async () => {
      if (entries.dirty) await entries.write();
      if (launch.dirty) await launch.write();
    }, 'Saved');
  const discard = () => {
    launch.discard();
    entries.discard();
  };

  return (
    <SettingsForm
      title="Logging"
      icon={LogFileIcon}
      className="settings"
      dirty={launch.dirty || entries.dirty}
      invalid={launch.invalid || entries.invalid}
      pending={pending}
      onSave={() => void save()}
      onDiscard={discard}
    >
      <FormSection title="Admin log" help="The .ADM file with connections, hits and kills. The kill feed of the hooks needs it.">
        <Toggle label="Write the admin log" checked={adminLog} onChange={(on) => launch.patch({ adminLog: on })} />
        <fieldset className="plain" disabled={!adminLog}>
          {(Object.entries(ADMIN_LOG_DETAILS) as [Entry, string][]).map(([key, label]) => (
            <Toggle key={key} label={label} checked={draft[key] !== ''} onChange={(on) => patch({ [key]: on ? '1' : '' })} />
          ))}
        </fieldset>
      </FormSection>

      <FormSection title="Server log" help="The .RPT file; crash reports quote its last lines. The statistics below are written into it.">
        <Toggle label="Write the detailed server log" checked={serverLog} onChange={(on) => launch.patch({ serverLog: on })} />
        <fieldset className="plain" disabled={!serverLog}>
          <Fields>
            {(Object.entries(STATISTICS) as [Entry, string][]).map(([key, label]) => (
              <Field key={key} label={label} error={problems[key]} width="xs">
                <NumberInput value={draft[key]} min={1} max={MAX_INTERVAL} unit="s" placeholder="Off" onChange={(value) => patch({ [key]: value })} />
              </Field>
            ))}
          </Fields>
        </fieldset>
      </FormSection>
    </SettingsForm>
  );
}
