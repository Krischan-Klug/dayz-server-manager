import { DEFAULT_INSTANCE } from '../../../../src/shared/defaults';
import { INSTANCE_BOUNDS } from '../../../../src/shared/limits';
import { useAction } from '../../async';
import { Field, FormSection, NumberInput, numberError, Toggle } from '../../components';
import { BackupsIcon } from '../../icons';
import { ConfigLoading } from '../../session';
import { useInstanceForm, type FormSpec } from './form';
import { LoggingSections, useLogging } from './Logging';
import { SettingsForm } from './SettingsForm';

interface BackupForm {
  onRestart: boolean;
  keep: string;
  keepLogs: string;
}

const BACKUPS: FormSpec<BackupForm> = {
  read: ({ backup, keepLogs }) => ({ onRestart: backup.onRestart, keep: String(backup.keep), keepLogs: String(keepLogs) }),
  write: (form, instance) => ({ ...instance, backup: { onRestart: form.onRestart, keep: Number(form.keep) }, keepLogs: Number(form.keepLogs) }),
  problems: (form) => ({
    keep: numberError(form.keep, INSTANCE_BOUNDS.backupKeep.min),
    keepLogs: numberError(form.keepLogs, INSTANCE_BOUNDS.keepLogs.min),
  }),
};

/** What is kept of the world and of the logs, and what the game logs; one save for all of it. */
export function BackupsAndLogs() {
  const backups = useInstanceForm(BACKUPS);
  const logging = useLogging();
  const { run, pending } = useAction();
  const { draft, problems, patch } = backups;
  if (!draft || !logging.launch.draft || !logging.entries.draft) return <ConfigLoading />;

  const forms = [logging.entries, backups, logging.launch];
  const save = () =>
    run(async () => {
      for (const form of forms) if (form.dirty) await form.write();
    }, 'Saved');

  return (
    <SettingsForm
      title="Backups & logs"
      icon={BackupsIcon}
      dirty={forms.some((form) => form.dirty)}
      invalid={forms.some((form) => form.invalid)}
      pending={pending}
      onSave={() => void save()}
      onDiscard={() => forms.forEach((form) => form.discard())}
    >
      <FormSection title="World backups">
        <Toggle label="Back up on every planned restart" checked={draft.onRestart} onChange={(onRestart) => patch({ onRestart })} />
        <Field
          label="Automatic backups to keep"
          help="Counts the backups of planned restarts and those taken before a restore or a wipe. Manual and uploaded backups stay until deleted."
          error={problems.keep}
          width="s"
        >
          <NumberInput
            value={draft.keep}
            min={INSTANCE_BOUNDS.backupKeep.min}
            placeholder={String(DEFAULT_INSTANCE.backup.keep)}
            onChange={(keep) => patch({ keep })}
          />
        </Field>
      </FormSection>

      <FormSection title="Log files">
        <Field
          label="Logs to keep"
          help="Logs and crash dumps of this many server starts, per kind of file. Older ones are deleted before each start."
          error={problems.keepLogs}
          width="s"
        >
          <NumberInput
            value={draft.keepLogs}
            min={INSTANCE_BOUNDS.keepLogs.min}
            unit="starts"
            placeholder={String(DEFAULT_INSTANCE.keepLogs)}
            onChange={(keepLogs) => patch({ keepLogs })}
          />
        </Field>
      </FormSection>

      <LoggingSections {...logging} />
    </SettingsForm>
  );
}
