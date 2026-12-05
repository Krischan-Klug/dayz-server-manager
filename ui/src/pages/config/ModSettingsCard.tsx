import { useEffect, useState } from 'react';
import type { ModuleId } from '../../../../src/shared/modules';
import type { ModSettingField, ModSettings, ModSettingValue } from '../../../../src/shared/types';
import { api } from '../../api';
import { useLoad } from '../../async';
import { Field, Fields, FormSection, Help, Loaded, LoadingCard, ModTag, NumberInput, numberError, Toggle } from '../../components';
import { useConfirm } from '../../dialog';
import type { Icon } from '../../icons';
import { StopNotice, usePlayersOnline, useServerOperation } from '../../status';
import { SettingsForm } from './SettingsForm';

/** A field as typed: a switch as 0 or 1, a number as its text, a list as one name a line. */
type Draft = Record<string, number | string>;

const draftOf = (settings: ModSettings): Draft =>
  Object.fromEntries(
    settings.groups.flatMap((group) => group.fields).map((field) => [field.key, Array.isArray(field.value) ? field.value.join('\n') : field.kind === 'number' ? String(field.value) : field.value]),
  );

const namesOf = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

/** The value a save sends for a field of the draft. */
function valueOf(field: ModSettingField, typed: number | string): ModSettingValue {
  if (field.kind === 'list') return namesOf(String(typed));
  return Number(typed);
}

const problemOf = (field: ModSettingField, typed: number | string) =>
  field.kind === 'number' ? numberError(String(typed), field.min ?? Number.MIN_SAFE_INTEGER, field.max) : undefined;

interface ModSettingsCardProps {
  module: ModuleId;
  /** The card's id in the module, as in `/api/modules/<module>/settings/<card>` */
  card: string;
  title: string;
  icon?: Icon;
}

/**
 * A card of settings a mod module declares, from the mod's own files. Saving while the server runs
 * stops it, writes and starts it again, since the mod reads its files on start and writes them itself.
 */
export function ModSettingsCard({ module, card, title, icon }: ModSettingsCardProps) {
  const settings = useLoad(() => api.modSettings(module, card));
  const { data, reload } = settings;
  const [draft, setDraft] = useState<Draft>();
  const { run, start, locked, up } = useServerOperation(() => void reload());
  const confirm = useConfirm();
  const online = usePlayersOnline();

  // A load or a save sets the draft to what the files hold.
  useEffect(() => setDraft(data && draftOf(data)), [data]);

  if (!data || !draft) return data === undefined ? <LoadingCard error={settings.error} onRetry={() => void reload()} /> : null;
  const fields = data.groups.flatMap((group) => group.fields);
  const saved = draftOf(data);
  const changed = fields.filter((field) => JSON.stringify(valueOf(field, draft[field.key]!)) !== JSON.stringify(valueOf(field, saved[field.key]!)));
  const invalid = fields.some((field) => problemOf(field, draft[field.key]!) !== undefined);
  const patch = (key: string, value: number | string) => setDraft({ ...draft, [key]: value });

  const save = async () => {
    const request = {
      revisions: data.revisions,
      values: Object.fromEntries(changed.map((field) => [field.key, valueOf(field, draft[field.key]!)])),
    };
    if (!up) {
      if (await run(() => api.saveModSettings(module, card, request), 'Saved')) await reload();
      return;
    }
    const confirmed = await confirm({
      title: `Save and restart?`,
      message: <StopNotice online={online}>The server stops, the {title} settings are saved, and it starts again.</StopNotice>,
      action: 'Save and restart',
      danger: true,
    });
    if (confirmed) await start(() => api.saveModSettings(module, card, request), 'Saved');
  };

  return (
    <SettingsForm
      title={
        <>
          {title}
          <ModTag module={module} />
        </>
      }
      icon={icon}
      dirty={changed.length > 0}
      invalid={invalid}
      pending={locked}
      saveLabel={up ? 'Save and restart' : 'Save'}
      onSave={() => void save()}
      onDiscard={() => setDraft(saved)}
    >
      <Loaded state={settings}>
        {({ groups }) =>
          groups.map((group) => {
            const switches = group.fields.filter((field) => field.kind === 'switch');
            const numbers = group.fields.filter((field) => field.kind === 'number');
            const lists = group.fields.filter((field) => field.kind === 'list');
            return (
              <FormSection key={group.title} title={group.title}>
                {switches.map((field) => (
                  <div key={field.key} className="row">
                    <Toggle label={field.label} checked={draft[field.key] === 1} onChange={(on) => patch(field.key, on ? 1 : 0)} />
                    {field.help && <Help topic={field.label}>{field.help}</Help>}
                  </div>
                ))}
                {numbers.length > 0 && (
                  <Fields>
                    {numbers.map((field) => (
                      <Field key={field.key} label={field.label} help={field.help} error={problemOf(field, draft[field.key]!)} width="s">
                        <NumberInput
                          value={String(draft[field.key])}
                          min={field.min}
                          max={field.max}
                          unit={field.unit}
                          onChange={(text) => patch(field.key, text)}
                        />
                      </Field>
                    ))}
                  </Fields>
                )}
                {lists.length > 0 && (
                  <Fields>
                    {lists.map((field) => (
                      <Field key={field.key} label={field.label} help={<>{field.help} One a line.</>} width="m">
                        <textarea
                          className="mono"
                          rows={Math.max(3, namesOf(String(draft[field.key])).length + 1)}
                          spellCheck={false}
                          value={String(draft[field.key])}
                          onChange={(event) => patch(field.key, event.target.value)}
                        />
                      </Field>
                    ))}
                  </Fields>
                )}
              </FormSection>
            );
          })
        }
      </Loaded>
    </SettingsForm>
  );
}
