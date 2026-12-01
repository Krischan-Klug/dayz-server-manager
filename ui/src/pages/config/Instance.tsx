import { useEffect, useState } from 'react';
import { EVENT_TYPES, type InstanceConfig } from '../../../../src/shared/types';
import { api } from '../../api';
import { Badge, Banner, Button, Card, Check, Field, Help, IconButton, Loading, SettingsForm } from '../../components';
import { useAction, useLoad } from '../../hooks';
import { BackupsIcon, BellIcon, DownloadIcon, PlusIcon, RestartIcon, ServerIcon, TrashIcon } from '../../icons';

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The instance settings as a draft. A section edits its own fields and saves the whole of it. */
function useInstance() {
  const { data, setData } = useLoad(api.config);
  const [draft, setDraft] = useState<InstanceConfig>();
  const { run, pending } = useAction();

  useEffect(() => {
    if (data) setDraft(data.instance);
  }, [data]);

  const saved = data?.instance;
  const patch = (changes: Partial<InstanceConfig>) => setDraft((current) => current && { ...current, ...changes });
  const save = (instance: InstanceConfig) => run(async () => setData(await api.saveInstance(instance)), 'Saved');

  return { saved, draft, patch, save, pending, dirty: !same(draft, saved) };
}

const LOADING = (
  <Card>
    <Loading />
  </Card>
);

export function General() {
  const { draft, patch, save, pending, dirty } = useInstance();
  if (!draft) return LOADING;

  return (
    <SettingsForm title="General" icon={ServerIcon} className="settings" dirty={dirty} pending={pending} onSave={() => void save(draft)}>
      <div className="form-grid">
        <Field label="Server name">
          <input value={draft.name} onChange={(event) => patch({ name: event.target.value })} />
        </Field>
        <Field label="Max players">
          <input type="number" min={1} max={127} value={draft.maxPlayers} onChange={(event) => patch({ maxPlayers: event.target.valueAsNumber })} />
        </Field>
        <Field label="Join password" help="Empty means anyone can join.">
          <input autoComplete="off" value={draft.password} onChange={(event) => patch({ password: event.target.value })} />
        </Field>
        <Field label="Logs to keep" help="Logs and crash dumps of this many server starts are kept. Older ones are deleted before each start.">
          <input type="number" min={1} value={draft.keepLogs} onChange={(event) => patch({ keepLogs: event.target.valueAsNumber })} />
        </Field>
      </div>
      <Check
        label={
          <>
            Start automatically
            <Help>Starts the server whenever its container starts, for example after the host rebooted.</Help>
          </>
        }
        checked={draft.autoStart}
        onChange={(autoStart) => patch({ autoStart })}
      />
    </SettingsForm>
  );
}

const minutesText = (minutes: number[]) => minutes.join(', ');
const parseMinutes = (text: string) => text.split(/[,\s]+/).filter(Boolean).map(Number);

export function Restarts() {
  const { saved, draft, patch, save, pending, dirty } = useInstance();
  /** The warning minutes as typed, until saved */
  const [warnings, setWarnings] = useState<string>();
  if (!draft || !saved) return LOADING;

  const { restart } = draft;
  const warnText = warnings ?? minutesText(saved.restart.warnMinutes);
  const setTimes = (times: string[]) => patch({ restart: { ...restart, times } });

  const submit = async () => {
    if (await save({ ...draft, restart: { ...restart, warnMinutes: parseMinutes(warnText) } })) setWarnings(undefined);
  };

  return (
    <SettingsForm
      title="Restarts"
      icon={RestartIcon}
      className="settings"
      dirty={dirty || warnText !== minutesText(saved.restart.warnMinutes)}
      pending={pending}
      onSave={() => void submit()}
    >
      <div className="field">
        <span className="field-label">Restart times</span>
        <div className="time-list">
          {restart.times.map((time, index) => (
            <div className="time" key={index}>
              <input
                type="time"
                aria-label={`Restart time ${index + 1}`}
                value={time}
                onChange={(event) => setTimes(restart.times.map((other, at) => (at === index ? event.target.value : other)))}
              />
              <IconButton icon={TrashIcon} label={`Remove ${time}`} onClick={() => setTimes(restart.times.filter((_, at) => at !== index))} />
            </div>
          ))}
          <Button variant="ghost" icon={PlusIcon} onClick={() => setTimes([...restart.times, '12:00'])}>
            Add time
          </Button>
        </div>
      </div>
      <div className="form-grid">
        <Field label="Warnings (minutes before)" help="Comma separated, for example 15, 5, 1.">
          <input className="mono" value={warnText} onChange={(event) => setWarnings(event.target.value)} />
        </Field>
        <Field
          label="Warning text"
          help={
            <>
              <code>{'{minutes}'}</code> and <code>{'{reason}'}</code> are replaced.
            </>
          }
        >
          <input value={restart.message} onChange={(event) => patch({ restart: { ...restart, message: event.target.value } })} />
        </Field>
      </div>
    </SettingsForm>
  );
}

export function Updates() {
  const { draft, patch, save, pending, dirty } = useInstance();
  if (!draft) return LOADING;
  const { updates } = draft;
  const patchUpdates = (changes: Partial<InstanceConfig['updates']>) => patch({ updates: { ...updates, ...changes } });

  return (
    <SettingsForm title="Updates" icon={DownloadIcon} className="settings" dirty={dirty} pending={pending} onSave={() => void save(draft)}>
      <div className="form-grid">
        <Field label="Check every (minutes)">
          <input type="number" min={2} value={updates.checkMinutes} onChange={(event) => patchUpdates({ checkMinutes: event.target.valueAsNumber })} />
        </Field>
        <Field label="Restart delay (minutes)" help="Time between finding an update and the restart that installs it.">
          <input
            type="number"
            min={0}
            value={updates.restartDelayMinutes}
            onChange={(event) => patchUpdates({ restartDelayMinutes: event.target.valueAsNumber })}
          />
        </Field>
      </div>
      <fieldset className="checks">
        <legend className="field-label">
          Install automatically
          <Help>Installed at every start, and a new release plans a restart. Otherwise updates are only reported.</Help>
        </legend>
        <Check label="Game updates" checked={updates.game} onChange={(game) => patchUpdates({ game })} />
        <Check label="Mod updates" checked={updates.mods} onChange={(mods) => patchUpdates({ mods })} />
      </fieldset>
    </SettingsForm>
  );
}

export function Backups() {
  const { draft, patch, save, pending, dirty } = useInstance();
  if (!draft) return LOADING;
  const { backup } = draft;

  return (
    <SettingsForm title="Backups" icon={BackupsIcon} className="settings" dirty={dirty} pending={pending} onSave={() => void save(draft)}>
      <div className="form-grid">
        <Field label="Automatic backups to keep" help="Counts the backups of planned restarts and those taken before a restore. Manual and uploaded backups stay until deleted.">
          <input type="number" min={1} value={backup.keep} onChange={(event) => patch({ backup: { ...backup, keep: event.target.valueAsNumber } })} />
        </Field>
      </div>
      <Check
        label="Back up on every planned restart"
        checked={backup.onRestart}
        onChange={(onRestart) => patch({ backup: { ...backup, onRestart } })}
      />
    </SettingsForm>
  );
}

export function Notifications() {
  const { saved, draft, patch, save, pending, dirty } = useInstance();
  if (!draft || !saved) return LOADING;
  const { notifications } = draft;
  const patchNotifications = (changes: Partial<InstanceConfig['notifications']>) =>
    patch({ notifications: { ...notifications, ...changes } });

  return (
    <SettingsForm title="Notifications" icon={BellIcon} className="settings" dirty={dirty} pending={pending} onSave={() => void save(draft)}>
      <Field
        label="Discord webhook URL"
        help="Empty turns notifications off. Discord creates one under the channel's settings → Integrations → Webhooks."
      >
        <input type="url" value={notifications.discordWebhook} onChange={(event) => patchNotifications({ discordWebhook: event.target.value.trim() })} />
      </Field>
      <fieldset className="checks">
        <legend className="field-label">Events</legend>
        {EVENT_TYPES.map((type) => (
          <Check
            key={type}
            label={type}
            checked={notifications.events.includes(type)}
            onChange={(checked) =>
              patchNotifications({
                events: checked
                  ? EVENT_TYPES.filter((other) => other === type || notifications.events.includes(other))
                  : notifications.events.filter((other) => other !== type),
              })
            }
          />
        ))}
      </fieldset>
      <NotificationTest webhook={saved.notifications.discordWebhook} changed={notifications.discordWebhook !== saved.notifications.discordWebhook} />
    </SettingsForm>
  );
}

/** Sends a test message through the saved webhook. */
function NotificationTest({ webhook, changed }: { webhook: string; changed: boolean }) {
  const [result, setResult] = useState<{ ok: boolean; error: string | null }>();
  const { run, pending } = useAction();

  return (
    <>
      <div className="row">
        <Button
          disabled={pending || changed || !webhook}
          title={changed ? 'Save the webhook first' : undefined}
          onClick={() => void run(async () => setResult(await api.testNotification()))}
        >
          Send test
        </Button>
        {!changed && result?.ok && <Badge tone="ok">Sent</Badge>}
      </div>
      {!changed && result?.error && <Banner kind="error">{result.error}</Banner>}
    </>
  );
}
