import { clock } from '../../../../src/shared/format';
import { fill, MAX_MESSAGE, oneLine, PLACEHOLDERS } from '../../../../src/shared/messages';
import { Button, Field, FormSection, IconButton, NumberInput, Toggle } from '../../components';
import { MessageIcon, PlusIcon, TrashIcon } from '../../icons';
import { ConfigLoading, useConfig } from '../../session';
import { useStatusOf } from '../../status';
import { useInstanceForm, type FormSpec } from './form';
import { EVERY, recurringProblem, type Recurring } from './recurring';
import { SettingsForm } from './SettingsForm';

interface MessagesForm {
  welcome: string;
  recurring: Recurring[];
}

const MESSAGES: FormSpec<MessagesForm> = {
  read: ({ messages }) => ({
    welcome: messages.welcome,
    recurring: messages.recurring.map((message) => ({ ...message, everyMinutes: String(message.everyMinutes) })),
  }),
  write: (form, instance) => ({
    ...instance,
    messages: {
      welcome: form.welcome.trim(),
      recurring: form.recurring.map((message) => ({ text: message.text.trim(), everyMinutes: Number(message.everyMinutes), enabled: message.enabled })),
    },
  }),
  problems: (form) => ({ recurring: recurringProblem(form.recurring) }),
};

/** The welcome to each player who joins and the messages repeated while the server runs. */
export function Messages() {
  const form = useInstanceForm(MESSAGES);
  const { config } = useConfig();
  const nextRestart = useStatusOf(({ status }) => status?.restart?.at ?? null);
  /** Players read times in the manager's zone, not in this browser's */
  const timeZone = useStatusOf(({ status }) => status?.timeZone);
  const { draft, problems, patch } = form;
  if (!draft || !config) return <ConfigLoading />;

  const { welcome, recurring } = draft;
  const { name, maxPlayers } = config.instance;
  // An example of what the placeholders become in game.
  const example = (text: string) =>
    oneLine(fill(text, { name: 'Survivor', players: '12', maxPlayers: String(maxPlayers), serverName: name, nextRestart: nextRestart ? clock(new Date(nextRestart), timeZone) : '-' }));
  /** Whether this input of a recurring message is the one its problem is about */
  const marked = (index: number, input: keyof Recurring) => (problems.recurring?.input === input && problems.recurring.rows.includes(index)) || undefined;
  const setRecurring = (index: number, changes: Partial<Recurring>) =>
    patch({ recurring: recurring.map((message, at) => (at === index ? { ...message, ...changes } : message)) });

  return (
    <SettingsForm
      title="Messages"
      icon={MessageIcon}
      {...form.props}
    >
      <FormSection
        title="Welcome"
        help={
          <>
            Sent to each player who joins, to that player alone. Empty sends none. <code>{'{name}'}</code> is the player's name.
          </>
        }
      >
        <Field label="Text" width="l">
          <input maxLength={MAX_MESSAGE} placeholder="Welcome to {serverName}, {name}!" value={welcome} onChange={(event) => patch({ welcome: event.target.value })} />
        </Field>
        {welcome.trim() && (
          <p className="preview">
            <span className="hint">Players read</span>
            <span>{example(welcome)}</span>
          </p>
        )}
      </FormSection>

      <FormSection title="Recurring" help="Sent to everyone, counted from the server start. Skipped while nobody is online and shortly before a restart.">
        {recurring.length === 0 && <p className="hint">No recurring messages</p>}
        <ul className="message-list bare-list">
          {recurring.map((message, index) => (
            <li key={index}>
              <input
                aria-label={`Message ${index + 1}`}
                aria-invalid={marked(index, 'text')}
                maxLength={MAX_MESSAGE}
                value={message.text}
                onChange={(event) => setRecurring(index, { text: event.target.value })}
              />
              <span className="unit">every</span>
              <NumberInput
                aria-label={`Interval of message ${index + 1}`}
                aria-invalid={marked(index, 'everyMinutes')}
                value={message.everyMinutes}
                min={EVERY.min}
                max={EVERY.max}
                unit="min"
                onChange={(everyMinutes) => setRecurring(index, { everyMinutes })}
              />
              <Toggle label={<span className="sr-only">Send message {index + 1}</span>} checked={message.enabled} onChange={(enabled) => setRecurring(index, { enabled })} />
              <IconButton icon={TrashIcon} label={`Remove message ${index + 1}`} onClick={() => patch({ recurring: recurring.filter((_, at) => at !== index) })} />
            </li>
          ))}
        </ul>
        {problems.recurring && <span className="field-error">{problems.recurring.message}</span>}
        <div>
          <Button variant="ghost" icon={PlusIcon} onClick={() => patch({ recurring: [...recurring, { text: '', everyMinutes: '30', enabled: true }] })}>
            Add message
          </Button>
        </div>
      </FormSection>

      <p className="hint">
        Placeholders:{' '}
        {PLACEHOLDERS.map((key, index) => (
          <span key={key}>
            {index > 0 && ', '}
            <code>{`{${key}}`}</code>
          </span>
        ))}
      </p>
    </SettingsForm>
  );
}
