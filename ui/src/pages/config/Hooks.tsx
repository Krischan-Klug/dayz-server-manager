import { useState } from 'react';
import { EVENT_GROUPS, EVENT_INFO } from '../../../../src/shared/events';
import { eventsOf, HOOK_EVENTS, type Delivery, type Hook, type HookEventType } from '../../../../src/shared/hooks';
import { api } from '../../api';
import { useAction, useLoad } from '../../async';
import { Badge, Button, Card, Help, Loaded, Toggle } from '../../components';
import { useConfirm } from '../../dialog';
import { formatWhen } from '../../format';
import { HookIcon, PlusIcon } from '../../icons';
import { HookDialog, KIND_LABELS } from './HookDialog';

/** Keeps the last deliveries current. */
const REFRESH_MS = 15_000;
/** Names in a summary before the rest is counted */
const SUMMARY_NAMES = 2;

/** What a hook is sent for, short: whole groups by their name, single events by their label. */
function summarize(events: HookEventType[]): string {
  if (events.length === 0) return 'No events';
  if (HOOK_EVENTS.every((type) => events.includes(type))) return 'All events';
  const names = EVENT_GROUPS.flatMap((group) => {
    const types = eventsOf(group);
    const chosen = types.filter((type) => events.includes(type));
    return chosen.length === types.length ? [group] : chosen.map((type) => EVENT_INFO[type].label);
  });
  if (names.length <= SUMMARY_NAMES + 1) return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return `${names.slice(0, SUMMARY_NAMES).join(', ')} and ${names.length - SUMMARY_NAMES} more`;
}

/** The outgoing hooks: one row each, edited in a dialog. */
export function Hooks() {
  const hooks = useLoad(api.hooks, { every: REFRESH_MS });
  const { reload } = hooks;
  const { run, pending } = useAction();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<Hook | 'new'>();

  const setEnabled = async (hook: Hook, enabled: boolean) => {
    if (await run(() => api.updateHook(hook.id, { enabled }))) await reload();
  };
  const test = async (hook: Hook) => {
    await run(async () => {
      const delivery = await api.testHook(hook.id);
      if (!delivery.ok) throw new Error(`Test failed: ${delivery.detail}`);
    }, 'Test delivered');
    // The row shows the outcome as its last delivery either way.
    await reload();
  };
  const remove = async (hook: Hook) => {
    if (!(await confirm({ title: `Delete ${hook.name}?`, action: 'Delete', danger: true }))) return;
    if (await run(() => api.deleteHook(hook.id), 'Hook deleted')) await reload();
  };

  return (
    <Card
      title={
        <>
          Hooks
          <Help topic="Hooks">A hook sends the events you pick to a Discord channel or any other web address as they happen.</Help>
        </>
      }
      icon={HookIcon}
      actions={
        <Button variant="primary" icon={PlusIcon} onClick={() => setEditing('new')}>
          Add hook
        </Button>
      }
    >
      <Loaded state={hooks} empty="Hooks send server events, such as crashes or bans, to a Discord channel or any web address.">
        {(list) => (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Sent for</th>
                  <th>Last delivery</th>
                  <th>Enabled</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.map((hook) => (
                  <tr key={hook.id}>
                    <td>
                      <div className="row">
                        <Badge tone="muted">{KIND_LABELS[hook.kind]}</Badge>
                        <span className="row-title">
                          {hook.name}
                          <span className="hint mono">{hook.host}</span>
                        </span>
                      </div>
                    </td>
                    <td title={hook.events.map((type) => EVENT_INFO[type].label).join(', ')}>{summarize(hook.events)}</td>
                    <td>
                      <LastDelivery last={hook.last} />
                    </td>
                    <td>
                      <Toggle
                        label={<span className="sr-only">Send through {hook.name}</span>}
                        checked={hook.enabled}
                        disabled={pending}
                        onChange={(enabled) => void setEnabled(hook, enabled)}
                      />
                    </td>
                    <td className="actions">
                      <Button variant="ghost" disabled={pending} onClick={() => void test(hook)}>
                        Test
                      </Button>
                      <Button variant="ghost" disabled={pending} onClick={() => setEditing(hook)}>
                        Edit
                      </Button>
                      <Button variant="ghost-danger" disabled={pending} onClick={() => void remove(hook)}>
                        Delete
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Loaded>
      {editing && <HookDialog hook={editing === 'new' ? undefined : editing} onClose={() => setEditing(undefined)} onSaved={() => void reload()} />}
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
