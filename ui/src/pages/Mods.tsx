import { useState, type FormEvent } from 'react';
import { modTitle, orderProblems, type OrderProblem } from '../../../src/shared/mods';
import type { ContentConfig, ModRef, ModUpdate } from '../../../src/shared/types';
import { api } from '../api';
import { useAction, useNotify } from '../async';
import { Badge, Button, Card, Empty, Help, IconButton } from '../components';
import { useConfirm } from '../dialog';
import { formatDate } from '../format';
import { ArrowDownIcon, ArrowUpIcon, ExternalIcon, ModsIcon, PlusIcon, ServerIcon, type Icon } from '../icons';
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
    : `Loads before ${modTitle(problem.before)}, which it requires`;

const resolveMod = async (input: string) => (await api.resolveMod(input)).items;

/** The list with the mod moved by `offset` places; as it is when the mod is not there or at that end. */
function moved(mods: ModRef[], id: string, offset: number): ModRef[] {
  const index = mods.findIndex((mod) => mod.id === id);
  const target = index + offset;
  if (index < 0 || target < 0 || target >= mods.length) return mods;
  const next = [...mods];
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}

export function Mods() {
  const { config, saveContent } = useConfig();
  const modUpdates = useStatusOf(({ status }) => status?.updates.mods);
  const { run, pending } = useAction();
  const notify = useNotify();
  const confirm = useConfirm();
  if (!config) return <ConfigLoading />;

  const { content } = config;
  const all = [...content.mods, ...content.serverMods];
  // The same rule as the config check on the Overview.
  const problems = orderProblems(all).map((list) => list.map(describeProblem));
  const updates = new Map((modUpdates ?? []).map((mod) => [mod.id, mod]));

  // Each change is made to the lists as saved, so a save refused as changed elsewhere is made again on the reloaded lists.
  const change = (update: (saved: ContentConfig) => ContentConfig) => saveContent(update, { retry: true });

  const move = (kind: ModKind, mod: ModRef, offset: number) => run(() => change((saved) => ({ ...saved, [kind]: moved(saved[kind], mod.id, offset) })));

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

  const remove = async (kind: ModKind, mod: ModRef) => {
    const confirmed = await confirm({ title: `Remove ${modTitle(mod)} from the mod list?`, action: 'Remove' });
    if (confirmed) await run(() => change((saved) => ({ ...saved, [kind]: saved[kind].filter((other) => other.id !== mod.id) })), 'Mod removed');
  };

  // The lists one under the other, so each mod fits on one line.
  return (
    <div className="stack">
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
            onMove={(mod, offset) => void move(kind, mod, offset)}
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
  /** Moves the mod by `offset` places: -1 up, 1 down */
  onMove: (mod: ModRef, offset: number) => void;
  onRemove: (mod: ModRef) => void;
  onAdd: (input: string) => Promise<boolean>;
}

function ModList({ title, icon, mods, pending, updates, problems, onMove, onRemove, onAdd }: ModListProps) {
  const [input, setInput] = useState('');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await onAdd(input.trim())) setInput('');
  };

  return (
    <Card title={title} icon={icon} actions={mods.length > 0 && <span className="hint">{mods.length}</span>}>
      {mods.length === 0 ? (
        <Empty>No mods</Empty>
      ) : (
        <ol className="mod-list divided bare-list">
          {mods.map((mod, index) => {
            const update = updates.get(mod.id);
            const issues = problems[index] ?? [];
            return (
              <li key={mod.id}>
                <span className="position">{index + 1}</span>
                <span className="mod-info">
                  <span className="mod-title ellipsis" title={modTitle(mod)}>
                    {modTitle(mod)}
                  </span>
                  <span className="mod-folder mono ellipsis">@{mod.name}</span>
                  {update && <ModUpdateBadge update={update} />}
                  {issues.length > 0 && <Badge tone="warn">Load order</Badge>}
                  {(update?.installedAt || issues.length > 0) && (
                    <Help topic={modTitle(mod)}>
                      {update?.installedAt && <span className="help-line">Version of {formatDate(update.installedAt)}</span>}
                      {issues.map((issue) => (
                        <span key={issue} className="help-line">
                          {issue}
                        </span>
                      ))}
                    </Help>
                  )}
                </span>
                <a className="link mod-id" href={workshopUrl(mod.id)} target="_blank" rel="noreferrer" title="Open in the Steam Workshop">
                  {mod.id}
                  <ExternalIcon />
                </a>
                <span className="row">
                  <IconButton icon={ArrowUpIcon} label={`Move ${modTitle(mod)} up`} disabled={pending || index === 0} onClick={() => onMove(mod, -1)} />
                  <IconButton
                    icon={ArrowDownIcon}
                    label={`Move ${modTitle(mod)} down`}
                    disabled={pending || index === mods.length - 1}
                    onClick={() => onMove(mod, 1)}
                  />
                  <Button variant="ghost" disabled={pending} onClick={() => onRemove(mod)}>
                    Remove
                  </Button>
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
