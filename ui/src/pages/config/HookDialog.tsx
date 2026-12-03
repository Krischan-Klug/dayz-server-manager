import { useId, useState, type FormEvent } from 'react';
import { EVENT_GROUPS, EVENT_INFO, type EventGroup } from '../../../../src/shared/events';
import { eventsOf, HOOK_EVENTS, HOOK_KINDS, MAX_HOOK_NAME, MAX_HOOK_SECRET, type Hook, type HookEventType, type HookKind } from '../../../../src/shared/hooks';
import { api } from '../../api';
import { useAction } from '../../async';
import { Button, Check, Chip, Field, Help, IconButton, Toggle } from '../../components';
import { Dialog } from '../../confirm';
import { TrashIcon } from '../../icons';

export const KIND_LABELS: Record<HookKind, string> = { discord: 'Discord', webhook: 'Webhook' };

const urlProblem = (url: string) =>
  URL.canParse(url) && /^https?:$/.test(new URL(url).protocol) ? undefined : 'Expected a web address starting with https://';

interface Draft {
  name: string;
  kind: HookKind;
  /** Empty keeps the saved one */
  url: string;
  events: HookEventType[];
  status: boolean;
  /** Empty keeps the saved one */
  secret: string;
  removeSecret: boolean;
}

interface HookDialogProps {
  /** Without one, a new hook */
  hook?: Hook;
  onClose: () => void;
  onSaved: () => void;
}

/** Adds or edits a hook. Its URL and secret are never shown, only replaced. */
export function HookDialog({ hook, onClose, onSaved }: HookDialogProps) {
  const [draft, setDraft] = useState<Draft>({
    name: hook?.name ?? '',
    kind: hook?.kind ?? 'discord',
    url: '',
    events: hook?.events ?? [],
    status: hook?.status ?? false,
    secret: '',
    removeSecret: false,
  });
  const { run, pending } = useAction();
  const patch = (changes: Partial<Draft>) => setDraft((previous) => ({ ...previous, ...changes }));

  const url = draft.url.trim();
  const problem = url ? urlProblem(url) : undefined;
  const valid = draft.name.trim() !== '' && (hook !== undefined || url !== '') && !problem;
  const webhook = draft.kind === 'webhook';

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!valid) return;
    const secret = draft.secret ? { secret: draft.secret } : draft.removeSecret ? { secret: '' } : {};
    const fields = { name: draft.name.trim(), kind: draft.kind, events: draft.events, status: !webhook && draft.status, ...(webhook && secret) };
    const saved = hook
      ? await run(() => api.updateHook(hook.id, { ...fields, ...(url && { url }) }), 'Hook saved')
      : await run(() => api.createHook({ ...fields, url, enabled: true }), 'Hook added');
    if (!saved) return;
    onSaved();
    onClose();
  };

  return (
    <Dialog title={hook ? `Edit ${hook.name}` : 'Add hook'} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <Field label="Name">
          <input data-autofocus autoComplete="off" maxLength={MAX_HOOK_NAME} value={draft.name} onChange={(event) => patch({ name: event.target.value })} />
        </Field>

        <div className="row">
          <div className="chips" role="group" aria-label="Kind">
            {HOOK_KINDS.map((kind) => (
              <Chip key={kind} on={draft.kind === kind} onClick={() => patch({ kind })}>
                {KIND_LABELS[kind]}
              </Chip>
            ))}
          </div>
          <Help topic="Webhook format">
            A webhook receives each event as JSON:
            <pre>{'{ "event": "crashed",\n  "text": "…",\n  "at": "<ISO time>",\n  "instance": "<server name>",\n  "data": { … } }'}</pre>
            With a secret, the header <code>X-Signature-256: sha256=&lt;hex&gt;</code> carries the HMAC-SHA256 of the body.
          </Help>
        </div>

        <Field label="URL" error={problem}>
          <input
            type="password"
            autoComplete="off"
            placeholder={hook ? 'Unchanged' : 'https://…'}
            value={draft.url}
            onChange={(event) => patch({ url: event.target.value })}
          />
        </Field>

        {webhook ? (
          <div className="row add-value">
            <Field label="Secret">
              <input
                type="password"
                autoComplete="off"
                maxLength={MAX_HOOK_SECRET}
                placeholder={hook?.secretSet && !draft.removeSecret ? 'Unchanged' : 'None'}
                value={draft.secret}
                onChange={(event) => patch({ secret: event.target.value, removeSecret: false })}
              />
            </Field>
            {hook?.secretSet && !draft.removeSecret && (
              <IconButton icon={TrashIcon} label="Remove secret" onClick={() => patch({ secret: '', removeSecret: true })} />
            )}
          </div>
        ) : (
          <Toggle label="Live status message" checked={draft.status} onChange={(status) => patch({ status })} />
        )}

        <EventPicker events={draft.events} onChange={(events) => patch({ events })} />

        <div className="row right">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!valid || pending}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** How many of these events are chosen, also as "All", "2 of 5" or "None". */
function countOf(types: readonly HookEventType[], events: HookEventType[]) {
  const count = types.filter((type) => events.includes(type)).length;
  const all = count === types.length;
  return { all, some: count > 0 && !all, text: all ? 'All' : count === 0 ? 'None' : `${count} of ${types.length}` };
}

/** The events of a hook: everything at once, a group at once, or single events of an opened group. */
function EventPicker({ events, onChange }: { events: HookEventType[]; onChange: (events: HookEventType[]) => void }) {
  const [open, setOpen] = useState<EventGroup>();
  const labelId = useId();
  const total = countOf(HOOK_EVENTS, events);

  const set = (types: readonly HookEventType[], on: boolean) =>
    // In the order of `HOOK_EVENTS`, so a saved hook does not differ by the order of the clicks.
    onChange(HOOK_EVENTS.filter((type) => (types.includes(type) ? on : events.includes(type))));

  return (
    <div className="stack dense" role="group" aria-labelledby={labelId}>
      <span id={labelId} className="field-label">
        Events
      </span>
      <div className="hook-event-row">
        <Check label={<strong>All events</strong>} checked={total.all} indeterminate={total.some} onChange={(on) => set(HOOK_EVENTS, on)} />
      </div>
      {EVENT_GROUPS.map((group) => {
        const types = eventsOf(group);
        const { all, some, text } = countOf(types, events);
        const expanded = open === group;
        return (
          <div key={group} className="hook-event-row">
            <div className="row">
              <span className="grow">
                <Check label={group} checked={all} indeterminate={some} onChange={(on) => set(types, on)} />
              </span>
              <span className="hint">{text}</span>
              <Button variant="ghost" aria-expanded={expanded} aria-label={`${expanded ? 'Hide' : 'Choose'} ${group} events`} onClick={() => setOpen(expanded ? undefined : group)}>
                {expanded ? 'Hide' : 'Choose'}
              </Button>
            </div>
            {expanded && (
              <fieldset className="checks hook-event-list" aria-label={`${group} events`}>
                {types.map((type) => (
                  <Check key={type} label={EVENT_INFO[type].label} checked={events.includes(type)} onChange={(on) => set([type], on)} />
                ))}
              </fieldset>
            )}
          </div>
        );
      })}
    </div>
  );
}
