import { fill, MAX_MESSAGE, oneLine, PLACEHOLDERS } from '../../../../src/shared/messages';
import { Button, Card, Field, FormSection, IconButton, Loading, NumberInput, numberError, SettingsForm, Toggle } from '../../components';
import { useConfig, useStatusOf } from '../../hooks';
import { MessageIcon, PlusIcon, TrashIcon } from '../../icons';
import { useInstanceForm, type FormSpec } from './form';

interface Recurring {
  text: string;
  everyMinutes: string;
  enabled: boolean;
}

interface MessagesForm {
  welcome: string;
  recurring: Recurring[];
}

const MAX_EVERY = 24 * 60;

function recurringProblem(recurring: Recurring[]): string | undefined {
  if (recurring.some((message) => !message.text.trim())) return 'Every message needs a text';
  const every = recurring.map((message) => numberError(message.everyMinutes, 1, MAX_EVERY)).find(Boolean);
  return every && `Interval: ${every}`;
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

const clock = (iso: string) => new Date(iso).toTimeString().slice(0, 5);

/** The welcome to each player who joins and the messages repeated while the server runs. */
export function Messages() {
  const form = useInstanceForm(MESSAGES);
  const { config } = useConfig();
  const nextRestart = useStatusOf(({ status }) => status?.restart?.at ?? null);
  const { draft, problems, patch } = form;
  if (!draft || !config) {
    return (
      <Card>
        <Loading />
      </Card>
    );
  }

  const { welcome, recurring } = draft;
  const { name, maxPlayers } = config.instance;
  // An example of what the placeholders become in game.
  const example = (text: string) =>
    oneLine(fill(text, { name: 'Survivor', players: '12', maxPlayers: String(maxPlayers), serverName: name, nextRestart: nextRestart ? clock(nextRestart) : '-' }));
  const setRecurring = (index: number, changes: Partial<Recurring>) =>
    patch({ recurring: recurring.map((message, at) => (at === index ? { ...message, ...changes } : message)) });

  return (
    <SettingsForm
      title="Messages"
      icon={MessageIcon}
      className="settings"
      dirty={form.dirty}
      invalid={form.invalid}
      pending={form.pending}
      onSave={form.save}
      onDiscard={form.discard}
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
        <ul className="message-list">
          {recurring.map((message, index) => (
            <li key={index}>
              <input
                aria-label={`Message ${index + 1}`}
                aria-invalid={!message.text.trim() || undefined}
                maxLength={MAX_MESSAGE}
                value={message.text}
                onChange={(event) => setRecurring(index, { text: event.target.value })}
              />
              <span className="unit">every</span>
              <NumberInput
                aria-label={`Interval of message ${index + 1}`}
                aria-invalid={Boolean(numberError(message.everyMinutes, 1, MAX_EVERY)) || undefined}
                value={message.everyMinutes}
                min={1}
                max={MAX_EVERY}
                unit="min"
                onChange={(everyMinutes) => setRecurring(index, { everyMinutes })}
              />
              <Toggle label={<span className="sr-only">Send message {index + 1}</span>} checked={message.enabled} onChange={(enabled) => setRecurring(index, { enabled })} />
              <IconButton icon={TrashIcon} label={`Remove message ${index + 1}`} onClick={() => patch({ recurring: recurring.filter((_, at) => at !== index) })} />
            </li>
          ))}
        </ul>
        {problems.recurring && <span className="field-error">{problems.recurring}</span>}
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
