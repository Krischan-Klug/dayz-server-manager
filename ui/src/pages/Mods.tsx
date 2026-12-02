import { useState, type FormEvent } from 'react';
import type { ContentConfig, ModRef, ModUpdate, WorkshopItem } from '../../../src/shared/types';
import { api } from '../api';
import { Badge, Button, Card, Empty, formatDate, Help, IconButton, Loading, RetryBanner } from '../components';
import { useConfirm } from '../confirm';
import { messageOf, useAction, useConfig, useNotify, useStatusOf } from '../hooks';
import { ArrowDownIcon, ArrowUpIcon, ExternalIcon, ModsIcon, PlusIcon, ServerIcon, type Icon } from '../icons';
import { Workshop, workshopUrl } from './mods/Workshop';

type ModKind = 'mods' | 'serverMods';
const LISTS: { kind: ModKind; title: string; icon: Icon }[] = [
  { kind: 'mods', title: 'Client + Server', icon: ModsIcon },
  { kind: 'serverMods', title: 'Server only', icon: ServerIcon },
];

const label = (mod: ModRef) => mod.title ?? mod.name;

/**
 * The mods behind a Workshop link or id, each preceded by the mods it requires that are not in
 * the list yet, resolved the same way.
 */
async function withRequirements(input: string, content: ContentConfig) {
  const all = [...content.mods, ...content.serverMods];
  const present = new Set(all.map((mod) => mod.id));
  const names = new Set(all.map((mod) => mod.name));
  const added: { mod: ModRef; required: boolean }[] = [];
  const failed: string[] = [];
  const { items } = await api.resolveMod(input);

  const visit = async (item: WorkshopItem, required: boolean) => {
    if (present.has(item.id)) return;
    present.add(item.id);
    for (const dependency of item.requires) {
      if (present.has(dependency.id)) continue;
      try {
        for (const resolved of (await api.resolveMod(dependency.id)).items) await visit(resolved, true);
      } catch (error) {
        failed.push(`${dependency.title}: ${messageOf(error)}`);
      }
    }
    // Two mods must never share a folder.
    const name = names.has(item.name) ? `${item.name}-${item.id}` : item.name;
    names.add(name);
    const requires = item.requires.map((dependency) => dependency.id);
    added.push({ mod: { id: item.id, name, title: item.title, ...(requires.length > 0 && { requires }) }, required });
  };
  for (const item of items) await visit(item, false);

  if (added.length === 0) throw new Error(`Already in the list: ${items.map((item) => item.title).join(', ')}`);
  return { added, failed };
}

export function Mods() {
  const { config, error, reload, saveContent } = useConfig();
  const modUpdates = useStatusOf(({ status }) => status?.updates.mods);
  const { run, pending } = useAction();
  const notify = useNotify();
  const confirm = useConfirm();
  if (!config) return <Card>{error ? <RetryBanner error={error} onRetry={() => void reload()} /> : <Loading />}</Card>;

  const { content } = config;
  const all = [...content.mods, ...content.serverMods];
  const position = new Map(all.map((mod, index) => [mod.id, index]));
  const updates = new Map((modUpdates ?? []).map((mod) => [mod.id, mod]));

  /** What the config check reports about a mod's place in the load order. */
  const orderProblems = (mod: ModRef, index: number) =>
    (mod.requires ?? []).flatMap((id) => {
      const at = position.get(id);
      if (at === undefined) return [`Requires Workshop item ${id}, which is not in the list`];
      return at > index ? [`Loads before ${label(all[at]!)}, which it requires`] : [];
    });

  const save = (kind: ModKind, mods: ModRef[], message?: string) => run(() => saveContent({ ...content, [kind]: mods }), message);

  const add = (kind: ModKind, input: string) =>
    run(async () => {
      const { added, failed } = await withRequirements(input, content);
      await saveContent({ ...content, [kind]: [...content[kind], ...added.map(({ mod }) => mod)] });
      const names = added.map(({ mod, required }) => `${label(mod)}${required ? ' (required)' : ''}`).join(', ');
      const problems = failed.length > 0 ? ` Not added: ${failed.join('; ')}` : '';
      notify(`Added ${names}.${problems}`, failed.length > 0 ? 'error' : 'ok');
    });

  const remove = async (kind: ModKind, mod: ModRef) => {
    const confirmed = await confirm({ title: `Remove ${label(mod)} from the mod list?`, action: 'Remove', danger: true });
    if (confirmed) await save(kind, content[kind].filter((other) => other !== mod), 'Mod removed');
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
            problems={(mod, index) => orderProblems(mod, offset + index)}
            onMove={(mods) => void save(kind, mods)}
            onRemove={(mod) => void remove(kind, mod)}
            onAdd={(input) => add(kind, input)}
          />
        );
      })}
      <Workshop inList={new Set(position.keys())} pending={pending} onAdd={(id) => void add('mods', id)} />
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
  problems: (mod: ModRef, index: number) => string[];
  onMove: (mods: ModRef[]) => void;
  onRemove: (mod: ModRef) => void;
  onAdd: (input: string) => Promise<boolean>;
}

function ModList({ title, icon, mods, pending, updates, problems, onMove, onRemove, onAdd }: ModListProps) {
  const [input, setInput] = useState('');

  const move = (index: number, offset: number) => {
    const next = [...mods];
    [next[index], next[index + offset]] = [next[index + offset]!, next[index]!];
    onMove(next);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await onAdd(input.trim())) setInput('');
  };

  return (
    <Card title={title} icon={icon} actions={mods.length > 0 && <span className="hint">{mods.length}</span>}>
      {mods.length === 0 ? (
        <Empty>No mods</Empty>
      ) : (
        <ol className="mod-list">
          {mods.map((mod, index) => {
            const update = updates.get(mod.id);
            const issues = problems(mod, index);
            return (
              <li key={mod.id}>
                <span className="position">{index + 1}</span>
                <span className="mod-info">
                  <span className="mod-title" title={label(mod)}>
                    {label(mod)}
                  </span>
                  <span className="mod-folder mono">@{mod.name}</span>
                  {update?.downloaded ? (
                    <Badge tone="muted" title="Loads with the next start">
                      Downloaded
                    </Badge>
                  ) : (
                    update?.available && update.installedAt && <Badge tone="warn">Update available</Badge>
                  )}
                  {update && !update.installedAt && <Badge tone="info">Not downloaded</Badge>}
                  {issues.length > 0 && <Badge tone="warn">Load order</Badge>}
                  {(update?.installedAt || issues.length > 0) && (
                    <Help>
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
                  <IconButton icon={ArrowUpIcon} label={`Move ${label(mod)} up`} disabled={pending || index === 0} onClick={() => move(index, -1)} />
                  <IconButton
                    icon={ArrowDownIcon}
                    label={`Move ${label(mod)} down`}
                    disabled={pending || index === mods.length - 1}
                    onClick={() => move(index, 1)}
                  />
                  <Button variant="ghost-danger" disabled={pending} onClick={() => onRemove(mod)}>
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
