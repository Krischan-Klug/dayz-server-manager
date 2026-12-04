import { DEFAULT_INSTANCE } from '../../../../src/shared/defaults';
import { INSTANCE_BOUNDS } from '../../../../src/shared/limits';
import { Field, Fields, FormSection, NumberInput, numberError, Toggle } from '../../components';
import { DownloadIcon } from '../../icons';
import { ConfigLoading } from '../../session';
import { useInstanceForm, type FormSpec } from './form';
import { SettingsForm } from './SettingsForm';

interface UpdateForm {
  game: boolean;
  mods: boolean;
  checkMinutes: string;
  restartDelayMinutes: string;
}

const UPDATES: FormSpec<UpdateForm> = {
  read: ({ updates }) => ({
    game: updates.game,
    mods: updates.mods,
    checkMinutes: String(updates.checkMinutes),
    restartDelayMinutes: String(updates.restartDelayMinutes),
  }),
  write: (form, instance) => ({
    ...instance,
    updates: { game: form.game, mods: form.mods, checkMinutes: Number(form.checkMinutes), restartDelayMinutes: Number(form.restartDelayMinutes) },
  }),
  problems: (form) => ({
    checkMinutes: numberError(form.checkMinutes, INSTANCE_BOUNDS.checkMinutes.min),
    restartDelayMinutes: numberError(form.restartDelayMinutes, INSTANCE_BOUNDS.restartDelayMinutes.min),
  }),
};

export function Updates() {
  const form = useInstanceForm(UPDATES);
  const { draft, problems, patch } = form;
  if (!draft) return <ConfigLoading />;
  const defaults = DEFAULT_INSTANCE.updates;

  return (
    <SettingsForm
      title="Updates"
      icon={DownloadIcon}
      className="settings"
      {...form.props}
    >
      <FormSection title="Install automatically" help="Installed at every start, and a new release plans a restart. Otherwise updates are only reported.">
        <Toggle label="Game updates" checked={draft.game} onChange={(game) => patch({ game })} />
        <Toggle label="Mod updates" checked={draft.mods} onChange={(mods) => patch({ mods })} />
      </FormSection>

      <FormSection title="Timing">
        <Fields>
          <Field label="Check every" error={problems.checkMinutes} width="xs">
            <NumberInput
              value={draft.checkMinutes}
              min={INSTANCE_BOUNDS.checkMinutes.min}
              unit="min"
              placeholder={String(defaults.checkMinutes)}
              onChange={(checkMinutes) => patch({ checkMinutes })}
            />
          </Field>
          <Field label="Restart delay" help="Time between finding an update and the restart that installs it." error={problems.restartDelayMinutes} width="xs">
            <NumberInput
              value={draft.restartDelayMinutes}
              min={INSTANCE_BOUNDS.restartDelayMinutes.min}
              unit="min"
              placeholder={String(defaults.restartDelayMinutes)}
              onChange={(restartDelayMinutes) => patch({ restartDelayMinutes })}
            />
          </Field>
        </Fields>
      </FormSection>
    </SettingsForm>
  );
}
