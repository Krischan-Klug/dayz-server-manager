import { useState, type DragEvent, type FormEvent, type KeyboardEvent } from 'react';
import { inOrderOf, modTitle, orderProblems, type OrderProblem } from '../../../src/shared/mods';
import type { ContentConfig, ModRef, ModUpdate } from '../../../src/shared/types';
import { api } from '../api';
import { useAction, useNotify } from '../async';
import { Badge, Button, Card, Empty, Help, IconButton } from '../components';
import { useConfirm } from '../dialog';
import { formatDate } from '../format';
import { ExternalIcon, GripIcon, ModsIcon, PlusIcon, ServerIcon, TrashIcon, type Icon } from '../icons';
import { ConfigLoading, useConfig } from '../session';
import { useStatusOf } from '../status';
import { ModUpdateBadge } from './mods/ModUpdateBadge';
import { withRequirements } from './mods/requirements';
import { Workshop, workshopUrl } from './mods/Workshop';
import './Mods.css';

type ModKind = 'mods' | 'serverMods';
const LISTS: { kind: ModKind; title: string; icon: Icon }[] = [
  { kind: 'mods', title: 'Client + Server', icon: ModsIcon },
  { kind: 'serverMods', title: 'Server only', icon: ServerIcon },
];

/** A load order problem in the words of the mod's help. */
const describeProblem = (problem: OrderProblem) =>
  problem.kind === 'missing'
    ? `Requires Workshop item ${problem.id}, which is not in the list`
    : `Must load after ${modTitle(problem.before)}, which it requires`;

const resolveMod = async (input: string) => (await api.resolveMod(input)).items;

/** The list with the mod taken out and put at the place of the target; as it is when either is not there. */
function reordered(mods: ModRef[], id: string, targetId: string): ModRef[] {
  const from = mods.findIndex((mod) => mod.id === id);
  const to = mods.findIndex((mod) => mod.id === targetId);
  if (from < 0 || to < 0 || from === to) return mods;
  const next = [...mods];
  const [mod] = next.splice(from, 1);
  next.splice(to, 0, mod!);
  return next;
}

export function Mods() {
  const { config, saveContent } = useConfig();
  const modUpdates = useStatusOf(({ status }) => status?.updates.mods);
  const started = useStatusOf(({ status }) => status?.startedMods);
  const { run, pending } = useAction();
  const notify = useNotify();
  const confirm = useConfirm();
  if (!config) return <ConfigLoading />;

  const { content } = config;
  const all = [...content.mods, ...content.serverMods];
  // The same rule as the config check on the Overview.
  const problems = orderProblems(all).map((list) => list.map(describeProblem));
  const updates = new Map((modUpdates ?? []).map((mod) => [mod.id, mod]));
  // Offered while the order differs from that of the running server's start.
  const orderChanged = started && LISTS.some(({ kind }) => inOrderOf(content[kind], started[kind]).some((mod, index) => mod.id !== content[kind][index]?.id));

  // Each change is made to the lists as saved, so a save refused as changed elsewhere is made again on the reloaded lists.
  const change = (update: (saved: ContentConfig) => ContentConfig) => saveContent(update, { retry: true });

  const move = (kind: ModKind, mod: ModRef, target: ModRef) => run(() => change((saved) => ({ ...saved, [kind]: reordered(saved[kind], mod.id, target.id) })));

  const add = (kind: ModKind, input: string) =>
    run(async () => {
      const { added, failed } = await withRequirements(input, content, resolveMod);
      await change((saved) => {
        const present = new Set([...saved.mods, ...saved.serverMods].map((mod) => mod.id));
        return { ...saved, [kind]: [...saved[kind], ...added.map(({ mod }) => mod).filter((mod) => !present.has(mod.id))] };
      });
      const names = added.map(({ mod, required }) => `${modTitle(mod)}${required ? ' (required)' : ''}`).join(', ');
      const problems = failed.length > 0 ? ` Not added: ${failed.join('; ')}` : '';
      notify(`Added ${names}.${problems}`, failed.length > 0 ? 'error' : 'ok');
    });

  const revert = (earlier: NonNullable<typeof started>) =>
    run(() => change((saved) => ({ ...saved, mods: inOrderOf(saved.mods, earlier.mods), serverMods: inOrderOf(saved.serverMods, earlier.serverMods) })), 'Order reverted to the last start');

  const remove = async (kind: ModKind, mod: ModRef) => {
    const confirmed = await confirm({ title: `Remove ${modTitle(mod)} from the mod list?`, action: 'Remove' });
    if (confirmed) await run(() => change((saved) => ({ ...saved, [kind]: saved[kind].filter((other) => other.id !== mod.id) })), 'Mod removed');
  };

  // The lists one under the other, so each mod fits on one line.
  return (
    <div className="stack">
      {started && orderChanged && (
        <div className="row">
          <span className="hint grow">The load order differs from the last start. Mods added since stay at the end of their list.</span>
          <Button disabled={pending} onClick={() => void revert(started)}>
            Revert order
          </Button>
        </div>
      )}
      {LISTS.map(({ kind, title, icon }) => {
        const offset = kind === 'mods' ? 0 : content.mods.length;
        return (
          <ModList
            key={kind}
            title={title}
            icon={icon}
            mods={content[kind]}
            pending={pending}
            updates={updates}
            problems={problems.slice(offset, offset + content[kind].length)}
            onMove={(mod, target) => void move(kind, mod, target)}
            onRemove={(mod) => void remove(kind, mod)}
            onAdd={(input) => add(kind, input)}
          />
        );
      })}
      <Workshop inList={new Set(all.map((mod) => mod.id))} pending={pending} onAdd={(id) => void add('mods', id)} />
    </div>
  );
}

interface ModListProps {
  title: string;
  icon: Icon;
  /** In load order */
  mods: ModRef[];
  pending: boolean;
  updates: ReadonlyMap<string, ModUpdate>;
  /** The load order problems of each mod, by index */
  problems: string[][];
  /** Moves the mod to the place of the target mod, which is in the same list */
  onMove: (mod: ModRef, target: ModRef) => void;
  onRemove: (mod: ModRef) => void;
  onAdd: (input: string) => Promise<boolean>;
}

function ModList({ title, icon, mods, pending, updates, problems, onMove, onRemove, onAdd }: ModListProps) {
  const [input, setInput] = useState('');
  /** The mod being dragged and the one it is over */
  const [drag, setDrag] = useState<{ mod: ModRef; over: string } | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await onAdd(input.trim())) setInput('');
  };

  const dragStart = (event: DragEvent<HTMLElement>, mod: ModRef) => {
    // The handle starts the drag, the whole line is what is seen moving.
    const line = event.currentTarget.closest('li');
    if (line) event.dataTransfer.setDragImage(line, 0, line.clientHeight / 2);
    event.dataTransfer.effectAllowed = 'move';
    // Firefox starts no drag without data.
    event.dataTransfer.setData('text/plain', mod.id);
    setDrag({ mod, over: mod.id });
  };

  const dragOver = (event: DragEvent<HTMLElement>, mod: ModRef) => {
    if (!drag) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (drag.over !== mod.id) setDrag({ ...drag, over: mod.id });
  };

  const drop = (event: DragEvent<HTMLElement>, target: ModRef) => {
    if (!drag) return;
    event.preventDefault();
    if (drag.mod.id !== target.id) onMove(drag.mod, target);
    setDrag(null);
  };

  /** Arrow keys on the handle move the mod one place, for those who do not drag. */
  const keyMove = (event: KeyboardEvent, index: number) => {
    const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
    const mod = mods[index];
    const target = mods[index + step];
    if (step === 0 || !mod) return;
    event.preventDefault();
    if (target && !pending) onMove(mod, target);
  };

  const from = drag ? mods.findIndex((mod) => mod.id === drag.mod.id) : -1;

  return (
    <Card title={title} icon={icon} actions={mods.length > 0 && <span className="hint">{mods.length}</span>}>
      {mods.length === 0 ? (
        <Empty>No mods</Empty>
      ) : (
        <ol className="mod-list divided bare-list">
          {mods.map((mod, index) => {
            const update = updates.get(mod.id);
            const issues = problems[index] ?? [];
            // The line shows where the mod goes: above when it comes from below, below when from above.
            const edge = drag?.over === mod.id && from !== index ? (from > index ? 'drop-above' : 'drop-below') : undefined;
            return (
              <li
                key={mod.id}
                className={drag?.mod.id === mod.id ? 'dragging' : edge}
                onDragOver={(event) => dragOver(event, mod)}
                onDrop={(event) => drop(event, mod)}
              >
                <IconButton
                  icon={GripIcon}
                  label={`Move ${modTitle(mod)}: drag it, or use the up and down arrow keys`}
                  // Not disabled while a move is saved: it would lose the focus, and the next arrow key with it.
                  draggable={!pending}
                  onDragStart={(event) => dragStart(event, mod)}
                  onDragEnd={() => setDrag(null)}
                  onKeyDown={(event) => keyMove(event, index)}
                />
                <span className="position">{index + 1}</span>
                <span className="mod-info">
                  <span className="mod-title ellipsis" title={modTitle(mod)}>
                    {modTitle(mod)}
                  </span>
                  {update && <ModUpdateBadge update={update} />}
                  {issues.length > 0 && <Badge tone="warn">Load order</Badge>}
                  <Help topic={modTitle(mod)}>
                    <span className="help-line">
                      Folder <span className="mono">@{mod.name}</span>
                    </span>
                    {update?.installedAt && <span className="help-line">Version of {formatDate(update.installedAt)}</span>}
                    {issues.map((issue) => (
                      <span key={issue} className="help-line">
                        {issue}
                      </span>
                    ))}
                  </Help>
                </span>
                <a className="link mod-id" href={workshopUrl(mod.id)} target="_blank" rel="noreferrer" title="Open in the Steam Workshop">
                  {mod.id}
                  <ExternalIcon />
                </a>
                <span className="row">
                  <IconButton variant="ghost-danger" icon={TrashIcon} label={`Remove ${modTitle(mod)}`} disabled={pending} onClick={() => onRemove(mod)} />
                </span>
              </li>
            );
          })}
        </ol>
      )}
      <form className="row card-foot" onSubmit={submit}>
        <input
          className="grow"
          aria-label={`Add to ${title}`}
          placeholder="Workshop link or ID"
          value={input}
          onChange={(event) => setInput(event.target.value)}
        />
        <Button type="submit" icon={PlusIcon} disabled={pending || !input.trim()}>
          Add
        </Button>
      </form>
    </Card>
  );
}
