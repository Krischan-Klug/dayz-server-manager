import { useState } from 'react';
import { DEFAULT_INSTANCE } from '../../../../src/shared/defaults';
import { restartMessage } from '../../../../src/shared/restart';
import { Button, Chip, Field, FormSection, IconButton, NumberInput, numberError, Toggle } from '../../components';
import { LiveIcon, PlusIcon, RestartIcon, TrashIcon } from '../../icons';
import { hasFlag, withFlag } from '../../launch';
import { ConfigLoading } from '../../session';
import { useInstanceForm, type FormSpec } from './form';
import { nextTime, timesProblem } from './restartTimes';
import { SettingsForm } from './SettingsForm';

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

const RESTART: FormSpec<RestartForm> = {
  read: ({ restart }) => ({ times: restart.times, warnMinutes: restart.warnMinutes, message: restart.message }),
  write: (form, instance) => ({
    ...instance,
    restart: { times: [...form.times].sort(), warnMinutes: descending(form.warnMinutes), message: form.message.trim() },
  }),
  problems: (form) => ({ times: timesProblem(form.times), message: form.message.trim() ? undefined : 'Required' }),
};

export function Restarts() {
  return (
    <div className="stack">
      <RestartTimes />
      <Recovery />
    </div>
  );
}

function RestartTimes() {
  const form = useInstanceForm(RESTART);
  const [other, setOther] = useState('');
  const { draft, problems, patch } = form;
  if (!draft) return <ConfigLoading />;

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
      {...form.props}
    >
      <FormSection title="Times" help="Local time of the server. A time is skipped when the server started less than 30 minutes before it.">
        {times.length === 0 && <p className="hint">No scheduled restarts</p>}
        <ul className="value-list time-list stack tight bare-list">
          {times.map((time, index) => (
            <li key={index}>
              <input
                type="time"
                aria-label={`Restart time ${index + 1}`}
                aria-invalid={problems.times?.rows.includes(index) || undefined}
                value={time}
                onChange={(event) => setTimes(times.map((other, at) => (at === index ? event.target.value : other)))}
              />
              <IconButton icon={TrashIcon} label={`Remove ${time || 'this time'}`} onClick={() => setTimes(times.filter((_, at) => at !== index))} />
            </li>
          ))}
        </ul>
        {problems.times && <span className="field-error">{problems.times.message}</span>}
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

const FREEZE_CHECK = '-freezecheck';

const RECOVERY: FormSpec<{ freezeCheck: boolean }> = {
  read: ({ launchArgs }) => ({ freezeCheck: hasFlag(launchArgs, FREEZE_CHECK) }),
  write: (form, instance) => ({ ...instance, launchArgs: withFlag(instance.launchArgs, FREEZE_CHECK, form.freezeCheck) }),
};

function Recovery() {
  const form = useInstanceForm(RECOVERY);
  if (!form.draft) return <ConfigLoading />;

  return (
    <SettingsForm
      title="Recovery"
      icon={LiveIcon}
      className="settings"
      {...form.props}
    >
      <FormSection
        title="Frozen server"
        help="The game ends itself when it freezes, and the manager starts it again. Otherwise a frozen server stays frozen and only shows as Not responding."
      >
        <Toggle label="Restart a frozen server" checked={form.draft.freezeCheck} onChange={(freezeCheck) => form.patch({ freezeCheck })} />
      </FormSection>
    </SettingsForm>
  );
}
