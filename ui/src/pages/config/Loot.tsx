import { useEffect, useMemo, useState } from 'react';
import type { LootFlags, LootFile, LootLists, LootOverview, LootType } from '../../../../src/shared/types';
import { api, isStale } from '../../api';
import { useAction, useLoad, useNotify } from '../../async';
import { Banner, Button, Card, Check, Empty, Field, FormSection, Loaded, NumberInput, Toggle } from '../../components';
import { Dialog, useConfirm, useConfirmDiscard } from '../../dialog';
import { LootTableIcon, PlusIcon, SaveIcon } from '../../icons';
import { useUnsaved } from '../../navigation';
import { applyLootDraft, createLootDraft, discardLootDraft, isLootTypeChanged, isValidLootType, lootDirtyCount, lootSave, rebaseLootDraft, renameLootType, setLootType, removeLootType, validateLootType, type LootDraft } from './lootDraft';
import './Loot.css';

const PAGE_SIZE = 200;
const numberKeys = ['nominal', 'min', 'lifetime', 'restock', 'quantmin', 'quantmax', 'cost'] as const;
type NumberKey = (typeof numberKeys)[number];
type SortKey = 'name' | NumberKey | 'category' | 'usage';

/** What each column of the table means, shown as the tooltip of its header. */
const COLUMN_HELP: Record<SortKey, string> = {
  name: "The item's class name, as the game knows it.",
  nominal: 'How many of this item the game tries to keep in the world.',
  min: 'The game spawns more of this item when fewer than this many exist, up to the nominal amount.',
  lifetime: 'Seconds an item lies untouched in the world before the game removes it.',
  restock: 'Seconds the game waits before it may respawn this item after one was removed. 0 spawns it without a wait.',
  quantmin: 'Lowest fill of a newly spawned item, as a percentage of its capacity (ammo count, liquid). -1 for items without a quantity.',
  quantmax: 'Highest fill of a newly spawned item, as a percentage of its capacity (ammo count, liquid). -1 for items without a quantity.',
  cost: "A weight the game's loot selection uses. Vanilla files mostly keep 100.",
  category: 'The loot category from cfglimitsdefinition.xml that groups this item for spawning.',
  usage: 'Where the item can spawn, such as military or police, from the usages in cfglimitsdefinition.xml.',
};

export function Loot() {
  const overview = useLoad(api.lootFiles);
  const [selected, setSelected] = useState<string>();
  useEffect(() => {
    const first = overview.data?.files[0]?.path;
    if (overview.data && (!selected || !overview.data.files.some((file) => file.path === selected))) setSelected(first);
  }, [overview.data, selected]);

  return (
    <div className="stack loot-page">
      <Loaded state={overview}>
        {(data) => <LootOverviewView data={data} selected={selected} onSelect={setSelected} onReload={overview.reload} />}
      </Loaded>
    </div>
  );
}

function LootOverviewView({ data, selected, onSelect, onReload }: { data: LootOverview; selected?: string; onSelect: (path: string) => void; onReload: () => Promise<void> }) {
  const confirmDiscard = useConfirmDiscard();
  /** The changes to a file live in its editor, so another file is opened only once they may go. */
  const select = async (path: string) => {
    if (path !== selected && (await confirmDiscard())) onSelect(path);
  };
  if (data.files.length === 0) {
    return <Card title="Loot" icon={LootTableIcon}><Empty>The server is not installed, so there are no loot files to edit.</Empty></Card>;
  }
  const file = data.files.find((candidate) => candidate.path === selected) ?? data.files[0];
  if (!file) return null;
  return (
    <>
      <Card title="Loot files" icon={LootTableIcon}>
        <div className="loot-file-picker">
          {data.files.map((candidate) => (
            <button key={candidate.path} type="button" className={candidate.path === file.path ? 'selected' : ''} onClick={() => void select(candidate.path)}>
              <span className="mono">{candidate.name}</span><span className="hint">{candidate.entries} entries</span>
            </button>
          ))}
        </div>
      </Card>
      <LootFileEditor key={file.path} file={file} lists={data.lists} onReloadOverview={onReload} />
    </>
  );
}

function LootFileEditor({ file, lists, onReloadOverview }: { file: LootFile; lists: LootLists; onReloadOverview: () => Promise<void> }) {
  const content = useLoad(() => api.lootTypes(file.path), { key: file.path });
  return <Loaded state={content}>{(initial) => <Editor file={file} lists={lists} initial={initial} onReloadOverview={onReloadOverview} />}</Loaded>;
}

function Editor({ file, lists, initial, onReloadOverview }: { file: LootFile; lists: LootLists; initial: { revision: string; types: LootType[]; duplicates: string[] }; onReloadOverview: () => Promise<void> }) {
  const [draft, setDraft] = useState<LootDraft>(() => createLootDraft(initial.types));
  const [duplicates, setDuplicates] = useState(initial.duplicates);
  const [revision, setRevision] = useState(initial.revision);
  /** The file changed elsewhere while there were changes to save; they are kept on top of it */
  const [conflict, setConflict] = useState(false);
  const [editing, setEditing] = useState<{ type: LootType; original?: string }>();
  const [filter, setFilter] = useState('');
  const [category, setCategory] = useState('');
  const [usage, setUsage] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean }>({ key: 'name', descending: false });
  const [limit, setLimit] = useState(PAGE_SIZE);
  const { run, pending } = useAction();
  const notify = useNotify();
  const confirm = useConfirm();
  const dirty = lootDirtyCount(draft);
  useUnsaved(dirty > 0);

  const types = useMemo(() => applyLootDraft(draft), [draft]);
  const filtered = useMemo(() => {
    const text = filter.trim().toLowerCase();
    const result = types.filter((type) => (!text || type.name.toLowerCase().includes(text)) && (!category || type.category === category) && (!usage || type.usage.includes(usage)));
    result.sort((a, b) => {
      const numericKey = sort.key as NumberKey;
      const left = sort.key === 'usage' ? a.usage.join(', ') : sort.key === 'name' ? a.name : sort.key === 'category' ? a.category ?? '' : a[numericKey];
      const right = sort.key === 'usage' ? b.usage.join(', ') : sort.key === 'name' ? b.name : sort.key === 'category' ? b.category ?? '' : b[numericKey];
      const comparison = String(left ?? '').localeCompare(String(right ?? ''), undefined, { numeric: true, sensitivity: 'base' });
      return sort.descending ? -comparison : comparison;
    });
    return result;
  }, [types, filter, category, usage, sort]);

  const patchType = (type: LootType) => setDraft((current) => setLootType(current, type));
  const save = async () => {
    const saveRequest = lootSave(draft, file.path, revision);
    if (saveRequest.set.some((type) => !isValidLootType(type))) {
      notify('Fix invalid loot values before saving.', 'error');
      return;
    }
    let answer: typeof initial | undefined;
    let stale = false;
    const ok = await run(async () => {
      try {
        answer = await api.saveLootTypes(saveRequest);
      } catch (error) {
        if (!isStale(error)) throw error;
        stale = true;
        answer = await api.lootTypes(file.path);
      }
    });
    if (!ok || !answer) return;
    const { types: current } = answer;
    setDuplicates(answer.duplicates);
    setRevision(answer.revision);
    setDraft(stale ? (mine) => rebaseLootDraft(mine, current) : createLootDraft(current));
    setConflict(stale);
    if (stale) return;
    notify('Saved. Restart the server to apply loot changes.');
    await onReloadOverview();
  };
  const discard = () => {
    setDraft((current) => discardLootDraft(current));
    setConflict(false);
  };
  const changeSort = (key: SortKey) => setSort((current) => ({ key, descending: current.key === key ? !current.descending : false }));
  const openEdit = (type: LootType) => setEditing({ type: cloneLootType(type), original: type.name });
  const add = () => setEditing({ type: emptyLootType(lists), original: undefined });
  const duplicate = (type: LootType) => {
    const names = new Set(types.map((candidate) => candidate.name));
    let name = `${type.name} copy`;
    let suffix = 2;
    while (names.has(name)) name = `${type.name} copy ${suffix++}`;
    setEditing({ type: { ...cloneLootType(type), name }, original: undefined });
  };
  const remove = async (type: LootType) => {
    if (!(await confirm({ title: 'Delete loot type?', message: <code>{type.name}</code>, action: 'Delete', danger: true }))) return;
    setDraft((current) => removeLootType(current, type.name));
  };
  const commitEdit = (type: LootType, original?: string) => {
    setDraft((current) => (original && original !== type.name ? renameLootType(current, original, type) : setLootType(current, type)));
    setEditing(undefined);
  };
  const names = new Set(types.map((type) => type.name));
  const editingNameTaken = editing && (!editing.original || editing.type.name !== editing.original) && names.has(editing.type.name);
  const visible = filtered.slice(0, limit);

  return (
    <Card title={<><span className="mono">{file.name}</span> <span className="hint">{types.length} types</span></>} actions={<Button icon={PlusIcon} onClick={add}>Add type</Button>}>
      {duplicates.length > 0 && <Banner kind="warn">Duplicate types: {duplicates.join(', ')}. The last entry is used by the game.</Banner>}
      {conflict && <Banner kind="warn">This file changed on the server since it was loaded, so nothing was saved. The table shows it as it is now, with your changes on top; saving again replaces only the types you changed.</Banner>}
      <div className="loot-filters">
        <Field label="Filter types" width="m"><input type="search" value={filter} placeholder="Type name" onChange={(event) => { setFilter(event.target.value); setLimit(PAGE_SIZE); }} /></Field>
        <Field label="Category" width="s"><select value={category} onChange={(event) => setCategory(event.target.value)}><option value="">All categories</option>{lists.categories.map((value) => <option key={value}>{value}</option>)}</select></Field>
        <Field label="Usage" width="s"><select value={usage} onChange={(event) => setUsage(event.target.value)}><option value="">All usages</option>{lists.usages.map((value) => <option key={value}>{value}</option>)}</select></Field>
      </div>
      <div className="table-scroll loot-table-scroll">
        <table className="loot-table"><thead><tr><th className="loot-actions-head" aria-label="Actions" /><th><button type="button" title={COLUMN_HELP.name} onClick={() => changeSort('name')}>Name {sort.key === 'name' && (sort.descending ? '↓' : '↑')}</button></th>{(['nominal', 'min', 'lifetime', 'restock', 'quantmin', 'quantmax', 'cost', 'category', 'usage'] as SortKey[]).map((key) => <th key={key}><button type="button" title={COLUMN_HELP[key]} onClick={() => changeSort(key)}>{key === 'quantmin' ? 'Quant min' : key === 'quantmax' ? 'Quant max' : key.charAt(0).toUpperCase() + key.slice(1)} {sort.key === key && (sort.descending ? '↓' : '↑')}</button></th>)}</tr></thead>
          <tbody>{visible.map((type) => <LootRow key={type.name} type={type} changed={isLootTypeChanged(draft, type)} onEdit={openEdit} onDuplicate={duplicate} onDelete={remove} onPatch={patchType} />)}</tbody>
        </table>
      </div>
      {visible.length < filtered.length && <Button variant="ghost" onClick={() => setLimit((current) => current + PAGE_SIZE)}>Show more ({filtered.length - visible.length} remaining)</Button>}
      {filtered.length === 0 && <Empty>No matching loot types</Empty>}
      {dirty > 0 && <div className="loot-savebar"><span className="grow">{dirty} unsaved {dirty === 1 ? 'change' : 'changes'}</span><Button onClick={discard}>Discard</Button><Button variant="primary" icon={SaveIcon} disabled={pending} onClick={() => void save()}>{pending ? 'Saving …' : `Save ${dirty} ${dirty === 1 ? 'change' : 'changes'}`}</Button></div>}
      {editing && <LootDialog type={editing.type} original={editing.original} lists={lists} nameTaken={Boolean(editingNameTaken)} onChange={(type) => setEditing((current) => current && { ...current, type })} onSubmit={() => commitEdit(editing.type, editing.original)} onClose={() => setEditing(undefined)} />}
    </Card>
  );
}

function LootRow({ type, changed, onEdit, onDuplicate, onDelete, onPatch }: { type: LootType; changed: boolean; onEdit: (type: LootType) => void; onDuplicate: (type: LootType) => void; onDelete: (type: LootType) => Promise<void>; onPatch: (type: LootType) => void }) {
  const number = (key: NumberKey) => <input className="loot-number" type="number" step={1} value={type[key] ?? ''} aria-label={`${type.name} ${key}`} onChange={(event) => onPatch({ ...type, [key]: event.target.value === '' ? null : Number(event.target.value) })} />;
  return <tr className={changed ? 'changed' : undefined}><td className="loot-actions"><Button variant="ghost" onClick={() => onEdit(type)}>Edit</Button><Button variant="ghost" onClick={() => onDuplicate(type)}>Duplicate</Button><Button variant="ghost-danger" onClick={() => void onDelete(type)}>Delete</Button></td><td><button type="button" className="loot-name" onClick={() => onEdit(type)}>{type.name}</button></td>{numberKeys.map((key) => <td key={key}>{number(key)}</td>)}<td>{type.category ?? '—'}</td><td className="loot-summary">{[...type.usage, ...type.value].join(', ') || '—'}</td></tr>;
}

function LootDialog({ type, original, lists, nameTaken, onChange, onSubmit, onClose }: { type: LootType; original?: string; lists: LootLists; nameTaken: boolean; onChange: (type: LootType) => void; onSubmit: () => void; onClose: () => void }) {
  const validation = validateLootType(type);
  const valid = validation.errors.length === 0 && !nameTaken;
  const flags: LootFlags = type.flags ?? { countInCargo: false, countInHoarder: false, countInMap: false, countInPlayer: false, crafted: false, deloot: false };
  const setFlag = (key: keyof LootFlags, checked: boolean) => onChange({ ...type, flags: { ...flags, [key]: checked } });
  const choices = (kind: 'usage' | 'value' | 'tag', values: string[]) => <fieldset className="loot-checks"><legend>{kind.charAt(0).toUpperCase() + kind.slice(1)}</legend>{[...new Set([...values, ...type[kind]])].map((value) => <Check key={value} label={value} checked={type[kind].includes(value)} onChange={(checked) => onChange({ ...type, [kind]: checked ? [...type[kind], value] : type[kind].filter((item) => item !== value) })} />)}</fieldset>;
  return (
    <Dialog wide title={original ? `Edit ${original}` : 'Add loot type'} onClose={onClose}>
      <form className="loot-dialog-fields" onSubmit={(event) => { event.preventDefault(); if (valid) onSubmit(); }}>
        <div className="loot-dialog">
          <Field label="Name" error={nameTaken ? 'A type with this name already exists' : validation.errors.find((error) => error.startsWith('Name'))}>
            <input data-autofocus value={type.name} onChange={(event) => onChange({ ...type, name: event.target.value })} />
          </Field>
          <FormSection title="Numbers">
            <div className="fields">
              {numberKeys.map((key) => <Field key={key} label={key}><NumberInput value={type[key] === null ? '' : String(type[key])} onChange={(value) => onChange({ ...type, [key]: value.trim() === '' ? null : Number(value) })} /></Field>)}
            </div>
            {validation.errors.filter((error) => !error.startsWith('Name')).map((error) => <p className="field-error" key={error}>{error}</p>)}
            {validation.warnings.map((warning) => <p className="hint" key={warning}>{warning}</p>)}
          </FormSection>
          <FormSection title="Flags">
            <div className="loot-flag-grid">{(Object.keys(flags) as (keyof LootFlags)[]).map((key) => <Toggle key={key} label={key} checked={flags[key]} onChange={(checked) => setFlag(key, checked)} />)}</div>
          </FormSection>
          <Field label="Category">
            <select value={type.category ?? ''} onChange={(event) => onChange({ ...type, category: event.target.value || null })}><option value="">None</option>{[...new Set([...(type.category ? [type.category] : []), ...lists.categories])].map((value) => <option key={value}>{value}</option>)}</select>
          </Field>
          {choices('usage', lists.usages)}
          {choices('value', lists.values)}
          {choices('tag', lists.tags)}
          <div className="row right"><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" disabled={!valid}>Apply</Button></div>
        </div>
      </form>
    </Dialog>
  );
}

function cloneLootType(type: LootType): LootType { return { ...type, flags: type.flags ? { ...type.flags } : null, usage: [...type.usage], value: [...type.value], tag: [...type.tag] }; }
function emptyLootType(lists: LootLists): LootType { return { name: '', nominal: null, min: null, lifetime: null, restock: null, quantmin: null, quantmax: null, cost: null, flags: null, category: lists.categories[0] ?? null, usage: [], value: [], tag: [] }; }
