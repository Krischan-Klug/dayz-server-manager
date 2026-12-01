import { useState, type FormEvent } from 'react';
import { eventsOf, HOOK_EVENT_INFO, HOOK_GROUPS, HOOK_KINDS, type Delivery, type Hook, type HookEventType, type HookKind } from '../../../../src/shared/hooks';
import { api } from '../../api';
import { Badge, Banner, Button, Card, Check, Chip, Empty, Field, formatWhen, Help, IconButton, Loading, plural, RetryBanner, Toggle } from '../../components';
import { Dialog, useConfirm } from '../../confirm';
import { useAction, useLoad } from '../../hooks';
import { HookIcon, PlusIcon, TrashIcon } from '../../icons';

/** Keeps the last deliveries current. */
const REFRESH_MS = 15_000;
const KIND_LABELS: Record<HookKind, string> = { discord: 'Discord', webhook: 'Webhook' };

const urlProblem = (url: string) =>
  URL.canParse(url) && /^https?:$/.test(new URL(url).protocol) ? undefined : 'Expected a web address starting with https://';

/** The outgoing hooks: one row each, edited in a dialog. */
export function Hooks() {
  const { data: hooks, error, reload } = useLoad(api.hooks, REFRESH_MS);
  const { run, pending } = useAction();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<Hook | 'new'>();

  const setEnabled = async (hook: Hook, enabled: boolean) => {
    if (await run(() => api.updateHook(hook.id, { enabled }))) await reload();
  };
  const remove = async (hook: Hook) => {
    if (!(await confirm({ title: `Remove ${hook.name}?`, action: 'Remove', danger: true }))) return;
    if (await run(() => api.deleteHook(hook.id), 'Hook removed')) await reload();
  };

  return (
    <Card
      title={
        <>
          Hooks
          <Help>A hook sends the events you pick to a Discord channel or any other web address as they happen.</Help>
        </>
      }
      icon={HookIcon}
      actions={
        <Button variant="primary" icon={PlusIcon} onClick={() => setEditing('new')}>
          Add hook
        </Button>
      }
    >
      {error && <RetryBanner error={error} onRetry={() => void reload()} />}
      {!hooks ? (
        !error && <Loading />
      ) : hooks.length === 0 ? (
        <Empty>No hooks</Empty>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Kind</th>
                <th>Host</th>
                <th>Events</th>
                <th>Last delivery</th>
                <th>Enabled</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {hooks.map((hook) => (
                <tr key={hook.id}>
                  <td>{hook.name}</td>
                  <td>
                    <Badge tone="info">{KIND_LABELS[hook.kind]}</Badge>
                  </td>
                  <td className="mono">{hook.host}</td>
                  <td>{plural(hook.events.length, 'event')}</td>
                  <td>
                    <LastDelivery last={hook.last} />
                  </td>
                  <td>
                    <Toggle
                      label={<span className="sr-only">Send through {hook.name}</span>}
                      checked={hook.enabled}
                      onChange={(enabled) => void setEnabled(hook, enabled)}
                    />
                  </td>
                  <td className="actions">
                    <Button variant="ghost" onClick={() => setEditing(hook)}>
                      Edit
                    </Button>
                    <Button variant="ghost-danger" disabled={pending} onClick={() => void remove(hook)}>
                      Remove
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <HookDialog hook={editing === 'new' ? undefined : editing} onClose={() => setEditing(undefined)} onChanged={() => void reload()} />}
    </Card>
  );
}

function LastDelivery({ last }: { last: Delivery | null }) {
  if (!last) return <span className="hint">Never</span>;
  return (
    <span className="row">
      <Badge tone={last.ok ? 'ok' : 'error'} title={last.detail}>
        {last.ok ? 'OK' : 'Failed'}
      </Badge>
      <time className="hint" dateTime={last.at}>
        {formatWhen(last.at)}
      </time>
    </span>
  );
}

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
  /** The hook was saved or tested */
  onChanged: () => void;
}

/** Adds or edits a hook. Its URL and secret are never shown, only replaced. */
function HookDialog({ hook, onClose, onChanged }: HookDialogProps) {
  const [draft, setDraft] = useState<Draft>({
    name: hook?.name ?? '',
    kind: hook?.kind ?? 'discord',
    url: '',
    events: hook?.events ?? [],
    status: hook?.status ?? false,
    secret: '',
    removeSecret: false,
  });
  const [result, setResult] = useState<Delivery>();
  const { run, pending } = useAction();
  const patch = (changes: Partial<Draft>) => setDraft((previous) => ({ ...previous, ...changes }));

  const url = draft.url.trim();
  const problem = url ? urlProblem(url) : undefined;
  const valid = draft.name.trim() !== '' && (hook !== undefined || url !== '') && !problem;
  const webhook = draft.kind === 'webhook';

  const setEvents = (types: HookEventType[], on: boolean) =>
    patch({ events: on ? [...new Set([...draft.events, ...types])] : draft.events.filter((type) => !types.includes(type)) });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!valid) return;
    const secret = draft.secret ? { secret: draft.secret } : draft.removeSecret ? { secret: '' } : {};
    const fields = { name: draft.name.trim(), kind: draft.kind, events: draft.events, status: !webhook && draft.status, ...(webhook && secret) };
    const saved = hook
      ? await run(() => api.updateHook(hook.id, { ...fields, ...(url && { url }) }), 'Hook saved')
      : await run(() => api.createHook({ ...fields, url, enabled: true }), 'Hook added');
    if (!saved) return;
    onChanged();
    onClose();
  };

  const test = async (id: string) => {
    if (await run(async () => setResult(await api.testHook(id)))) onChanged();
  };

  return (
    <Dialog title={hook ? `Edit ${hook.name}` : 'Add hook'} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <Field label="Name">
          <input data-autofocus autoComplete="off" maxLength={60} value={draft.name} onChange={(event) => patch({ name: event.target.value })} />
        </Field>

        <div className="row">
          <div className="chips" role="group" aria-label="Kind">
            {HOOK_KINDS.map((kind) => (
              <Chip key={kind} on={draft.kind === kind} onClick={() => patch({ kind })}>
                {KIND_LABELS[kind]}
              </Chip>
            ))}
          </div>
          <Help>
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
                maxLength={200}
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

        <div className="hook-events">
          {HOOK_GROUPS.map((group) => {
            const types = eventsOf(group);
            const count = types.filter((type) => draft.events.includes(type)).length;
            return (
              <fieldset key={group} className="checks">
                <legend>
                  <Check
                    label={<strong>{group}</strong>}
                    checked={count === types.length}
                    indeterminate={count > 0 && count < types.length}
                    onChange={(on) => setEvents(types, on)}
                  />
                </legend>
                {types.map((type) => (
                  <Check
                    key={type}
                    label={HOOK_EVENT_INFO[type].label}
                    checked={draft.events.includes(type)}
                    onChange={(on) => setEvents([type], on)}
                  />
                ))}
              </fieldset>
            );
          })}
        </div>

        {hook && (
          <div className="row">
            <Button disabled={pending} onClick={() => void test(hook.id)}>
              Send test
            </Button>
            {result?.ok && <Badge tone="ok">Delivered</Badge>}
          </div>
        )}
        {result && !result.ok && <Banner kind="error">{result.detail}</Banner>}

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
