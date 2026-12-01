import { useState } from 'react';
import { DEFAULT_INSTANCE } from '../../../../src/config/defaults';
import { restartMessage } from '../../../../src/shared/restart';
import { EVENT_TYPES, type EventType } from '../../../../src/shared/types';
import { api } from '../../api';
import {
  Badge,
  Banner,
  Button,
  Card,
  Check,
  Chip,
  Field,
  Fields,
  FormSection,
  IconButton,
  Loading,
  NumberInput,
  numberError,
  SettingsForm,
  Toggle,
} from '../../components';
import { useAction, useConfig } from '../../hooks';
import { BackupsIcon, BellIcon, DownloadIcon, PlusIcon, RestartIcon, TrashIcon } from '../../icons';
import { useInstanceForm, type FormSpec } from './form';

const LOADING = (
  <Card>
    <Loading />
  </Card>
);

// --- Restarts ------------------------------------------------------------------

interface RestartForm {
  times: string[];
  warnMinutes: number[];
  message: string;
}

/** Warning times offered with one click. */
const COMMON_WARNINGS = [30, 15, 10, 5, 3, 1];
/** Warnings further ahead than a day would never be sent. */
const MAX_WARNING = 24 * 60;

const descending = (values: number[]) => [...new Set(values)].sort((a, b) => b - a);

function timesProblem(times: string[]): string | undefined {
  if (times.some((time) => !time)) return 'Every row needs a time';
  const twice = times.find((time, index) => times.indexOf(time) !== index);
  return twice ? `${twice} is listed twice` : undefined;
}

const RESTART: FormSpec<RestartForm> = {
  read: ({ restart }) => ({ times: restart.times, warnMinutes: restart.warnMinutes, message: restart.message }),
  write: (form, instance) => ({
    ...instance,
    restart: { times: [...form.times].sort(), warnMinutes: descending(form.warnMinutes), message: form.message.trim() },
  }),
  problems: (form) => ({ times: timesProblem(form.times), message: form.message.trim() ? undefined : 'Required' }),
};

/** The next full hour six hours after the last time that is not taken yet. */
function nextTime(times: string[]): string {
  const last = times.findLast(Boolean);
  let hour = last ? Number(last.split(':')[0]) + 6 : 12;
  for (let tries = 0; tries < 24; tries++, hour++) {
    const time = `${String(hour % 24).padStart(2, '0')}:00`;
    if (!times.includes(time)) return time;
  }
  return '';
}

export function Restarts() {
  const form = useInstanceForm(RESTART);
  const [other, setOther] = useState('');
  const { draft, problems, patch } = form;
  if (!draft) return LOADING;

  const { times, warnMinutes, message } = draft;
  const setTimes = (next: string[]) => patch({ times: next });
  const toggleWarning = (minutes: number) =>
    patch({ warnMinutes: warnMinutes.includes(minutes) ? warnMinutes.filter((other) => other !== minutes) : descending([...warnMinutes, minutes]) });
  const otherProblem = other && (numberError(other, 1, MAX_WARNING) ?? (warnMinutes.includes(Number(other)) ? 'Already selected' : undefined));
  const addOther = () => {
    if (!other || otherProblem) return;
    toggleWarning(Number(other));
    setOther('');
  };
  const offered = descending([...COMMON_WARNINGS, ...warnMinutes]);
  const example = restartMessage(message, warnMinutes.at(-1) ?? 5, [{ kind: 'schedule' }]);

  return (
    <SettingsForm
      title="Restarts"
      icon={RestartIcon}
      className="settings"
      dirty={form.dirty}
      invalid={form.invalid}
      pending={form.pending}
      onSave={form.save}
      onDiscard={form.discard}
    >
      <FormSection title="Times" help="Local time of the server. A time is skipped when the server started less than 30 minutes before it.">
        {times.length === 0 && <p className="hint">No scheduled restarts</p>}
        <ul className="time-list">
          {times.map((time, index) => (
            <li key={index}>
              <input
                type="time"
                aria-label={`Restart time ${index + 1}`}
                aria-invalid={!time || times.indexOf(time) !== index ? true : undefined}
                value={time}
                onChange={(event) => setTimes(times.map((other, at) => (at === index ? event.target.value : other)))}
              />
              <IconButton icon={TrashIcon} label={`Remove ${time || 'this time'}`} onClick={() => setTimes(times.filter((_, at) => at !== index))} />
            </li>
          ))}
        </ul>
        {problems.times && <span className="field-error">{problems.times}</span>}
        <div>
          <Button variant="ghost" icon={PlusIcon} onClick={() => setTimes([...times, nextTime(times)])}>
            Add time
          </Button>
        </div>
      </FormSection>

      <FormSection title="Warnings" help="Minutes before a planned restart. Each one sends the message below in game.">
        <div className="chips" role="group" aria-label="Warn this many minutes before">
          {offered.map((minutes) => (
            <Chip key={minutes} on={warnMinutes.includes(minutes)} onClick={() => toggleWarning(minutes)}>
              {minutes} min
            </Chip>
          ))}
        </div>
        {warnMinutes.length === 0 && <p className="hint">No warnings</p>}
        <div className="row add-value">
          <Field label="Other" error={otherProblem} width="xs">
            <NumberInput
              value={other}
              min={1}
              max={MAX_WARNING}
              unit="min"
              onChange={setOther}
              onKeyDown={(event) => {
                // Enter adds the value instead of saving the form.
                if (event.key !== 'Enter') return;
                event.preventDefault();
                addOther();
              }}
            />
          </Field>
          <Button disabled={!other || Boolean(otherProblem)} onClick={addOther}>
            Add
          </Button>
        </div>
      </FormSection>

      <FormSection
        title="Message"
        help={
          <>
            <code>{'{minutes}'}</code> and <code>{'{reason}'}</code> are replaced.
          </>
        }
      >
        <Field label="Text" error={problems.message} width="l">
          <input placeholder={DEFAULT_INSTANCE.restart.message} value={message} onChange={(event) => patch({ message: event.target.value })} />
        </Field>
        <p className="preview">
          <span className="hint">Players read</span>
          <span>{example}</span>
        </p>
      </FormSection>
    </SettingsForm>
  );
}

// --- Updates -------------------------------------------------------------------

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
  problems: (form) => ({ checkMinutes: numberError(form.checkMinutes, 2), restartDelayMinutes: numberError(form.restartDelayMinutes, 0) }),
};

export function Updates() {
  const form = useInstanceForm(UPDATES);
  const { draft, problems, patch } = form;
  if (!draft) return LOADING;
  const defaults = DEFAULT_INSTANCE.updates;

  return (
    <SettingsForm
      title="Updates"
      icon={DownloadIcon}
      className="settings"
      dirty={form.dirty}
      invalid={form.invalid}
      pending={form.pending}
      onSave={form.save}
      onDiscard={form.discard}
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
              min={2}
              unit="min"
              placeholder={String(defaults.checkMinutes)}
              onChange={(checkMinutes) => patch({ checkMinutes })}
            />
          </Field>
          <Field label="Restart delay" help="Time between finding an update and the restart that installs it." error={problems.restartDelayMinutes} width="xs">
            <NumberInput
              value={draft.restartDelayMinutes}
              min={0}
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

// --- Backups and logs ----------------------------------------------------------

interface BackupForm {
  onRestart: boolean;
  keep: string;
  keepLogs: string;
}

const BACKUPS: FormSpec<BackupForm> = {
  read: ({ backup, keepLogs }) => ({ onRestart: backup.onRestart, keep: String(backup.keep), keepLogs: String(keepLogs) }),
  write: (form, instance) => ({ ...instance, backup: { onRestart: form.onRestart, keep: Number(form.keep) }, keepLogs: Number(form.keepLogs) }),
  problems: (form) => ({ keep: numberError(form.keep, 1), keepLogs: numberError(form.keepLogs, 1) }),
};

export function BackupsAndLogs() {
  const form = useInstanceForm(BACKUPS);
  const { draft, problems, patch } = form;
  if (!draft) return LOADING;

  return (
    <SettingsForm
      title="Backups and logs"
      icon={BackupsIcon}
      className="settings"
      dirty={form.dirty}
      invalid={form.invalid}
      pending={form.pending}
      onSave={form.save}
      onDiscard={form.discard}
    >
      <FormSection title="World backups">
        <Toggle label="Back up on every planned restart" checked={draft.onRestart} onChange={(onRestart) => patch({ onRestart })} />
        <Field
          label="Automatic backups to keep"
          help="Counts the backups of planned restarts and those taken before a restore or a wipe. Manual and uploaded backups stay until deleted."
          error={problems.keep}
          width="s"
        >
          <NumberInput value={draft.keep} min={1} placeholder={String(DEFAULT_INSTANCE.backup.keep)} onChange={(keep) => patch({ keep })} />
        </Field>
      </FormSection>

      <FormSection title="Logs">
        <Field
          label="Logs to keep"
          help="Logs and crash dumps of this many server starts, per kind of file. Older ones are deleted before each start."
          error={problems.keepLogs}
          width="s"
        >
          <NumberInput
            value={draft.keepLogs}
            min={1}
            unit="starts"
            placeholder={String(DEFAULT_INSTANCE.keepLogs)}
            onChange={(keepLogs) => patch({ keepLogs })}
          />
        </Field>
      </FormSection>
    </SettingsForm>
  );
}

// --- Notifications -------------------------------------------------------------

interface NotificationForm {
  discordWebhook: string;
  events: EventType[];
}

function webhookProblem(url: string): string | undefined {
  if (!url) return undefined;
  return URL.canParse(url) && /^https?:$/.test(new URL(url).protocol) ? undefined : 'Expected a web address starting with https://';
}

const NOTIFICATIONS: FormSpec<NotificationForm> = {
  read: ({ notifications }) => ({ discordWebhook: notifications.discordWebhook, events: notifications.events }),
  write: (form, instance) => ({ ...instance, notifications: { discordWebhook: form.discordWebhook.trim(), events: form.events } }),
  problems: (form) => ({ discordWebhook: webhookProblem(form.discordWebhook.trim()) }),
};

export function Notifications() {
  const form = useInstanceForm(NOTIFICATIONS);
  const { config } = useConfig();
  const { draft, problems, patch } = form;
  if (!draft || !config) return LOADING;
  const saved = config.instance.notifications.discordWebhook;

  return (
    <SettingsForm
      title="Notifications"
      icon={BellIcon}
      className="settings"
      dirty={form.dirty}
      invalid={form.invalid}
      pending={form.pending}
      onSave={form.save}
      onDiscard={form.discard}
    >
      <FormSection title="Discord">
        <Field
          label="Webhook URL"
          help="Empty turns notifications off. Discord creates one under the channel's settings → Integrations → Webhooks."
          error={problems.discordWebhook}
          width="l"
        >
          <input
            type="url"
            placeholder="https://discord.com/api/webhooks/…"
            value={draft.discordWebhook}
            onChange={(event) => patch({ discordWebhook: event.target.value })}
          />
        </Field>
        <NotificationTest webhook={saved} changed={draft.discordWebhook.trim() !== saved} />
      </FormSection>

      <FormSection title="Events">
        <fieldset className="checks" aria-label="Events to send">
          {EVENT_TYPES.map((type) => (
            <Check
              key={type}
              label={type}
              checked={draft.events.includes(type)}
              onChange={(checked) =>
                patch({
                  events: checked
                    ? EVENT_TYPES.filter((other) => other === type || draft.events.includes(other))
                    : draft.events.filter((other) => other !== type),
                })
              }
            />
          ))}
        </fieldset>
      </FormSection>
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
