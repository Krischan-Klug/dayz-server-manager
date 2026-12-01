import { useRef, useState, type ReactNode } from 'react';
import type { EconomyFile, EconomyGroup, VanillaReport } from '../../../../src/shared/types';
import { api } from '../../api';
import { Badge, Banner, Button, Card, Empty, Loading, plural } from '../../components';
import { useConfirm } from '../../confirm';
import { replaceRouteQuery, useAction, useLoad, useRouteQuery } from '../../hooks';
import { ChestIcon, PlusIcon, UploadIcon } from '../../icons';

type Reload = () => Promise<void>;

interface Filters {
  /** Folder of the selected group */
  group: string | null;
  type: string | null;
  name: string;
}

const load = async () => {
  const [overview, vanilla] = await Promise.all([api.economy(), api.vanilla()]);
  return { overview, vanilla };
};

const fileName = (path: string) => path.split('/').at(-1)!;

/** The filters live in the route query, so they are still set after opening a file and going back. */
function useFilters(): [Filters, (changes: Partial<Filters>) => void] {
  const query = useRouteQuery();
  const filters: Filters = { group: query.get('group'), type: query.get('type'), name: query.get('name') ?? '' };
  const change = (changes: Partial<Filters>) => {
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries({ ...filters, ...changes })) if (value) next.set(key, value);
    replaceRouteQuery(next);
  };
  return [filters, change];
}

/** A group's name: a mod's title, else the folder. */
function GroupName({ group }: { group: EconomyGroup }) {
  return group.modId ? <>{group.title}</> : <span className="mono">{group.title}</span>;
}

export function Economy() {
  const { data, error, reload } = useLoad(load);
  const [filters, setFilters] = useFilters();

  if (error) return <Banner kind="error">{error}</Banner>;
  if (!data) {
    return (
      <Card>
        <Loading />
      </Card>
    );
  }
  const { overview, vanilla } = data;
  const { groups, files } = overview;

  // A filter that matches nothing any more, say after the last file of a folder was removed, counts as All.
  const group = groups.find((candidate) => candidate.folder === filters.group);
  const types = [...new Set(files.map((file) => file.type))];
  const type = types.find((candidate) => candidate === filters.type);
  const shown = files.filter(
    (file) =>
      (!group || file.folder === group.folder) &&
      (!type || file.type === type) &&
      file.name.toLowerCase().includes(filters.name.trim().toLowerCase()),
  );
  const count = (match: (file: EconomyFile) => boolean) => files.filter(match).length;

  return (
    <div className="stack">
      <Card title="Economy files" icon={ChestIcon}>
        <div className="filters">
          <span className="field-label">Group</span>
          <div className="chips">
            <Chip on={!group} count={files.length} onClick={() => setFilters({ group: null })}>
              All
            </Chip>
            {groups.map((candidate) => (
              <Chip
                key={candidate.folder}
                on={candidate === group}
                count={count((file) => file.folder === candidate.folder)}
                onClick={() => setFilters({ group: candidate.folder })}
              >
                <GroupName group={candidate} />
              </Chip>
            ))}
          </div>

          {types.length > 0 && (
            <>
              <span className="field-label">Loaded as</span>
              <div className="chips">
                <Chip on={!type} count={files.length} onClick={() => setFilters({ type: null })}>
                  All
                </Chip>
                {types.map((candidate) => (
                  <Chip
                    key={candidate}
                    on={candidate === type}
                    count={count((file) => file.type === candidate)}
                    onClick={() => setFilters({ type: candidate })}
                  >
                    {candidate}
                  </Chip>
                ))}
              </div>
            </>
          )}

          <label className="field-label" htmlFor="economy-name">
            File
          </label>
          <input
            id="economy-name"
            type="search"
            placeholder="Filter by name"
            value={filters.name}
            onChange={(event) => setFilters({ name: event.target.value })}
          />
        </div>

        {group ? (
          <GroupStrip
            key={group.folder}
            group={group}
            mods={groups.filter((candidate) => candidate.modId)}
            onChanged={reload}
            onMoved={(folder) => setFilters({ group: folder })}
          />
        ) : (
          <AddToGroup groups={groups} onAdded={reload} />
        )}

        {shown.length > 0 ? (
          <FileTable files={shown} groups={groups} onChanged={reload} />
        ) : files.length === 0 || (group && !type && !filters.name) ? (
          <Empty>No economy files</Empty>
        ) : (
          <div className="row">
            <Empty>No matching files</Empty>
            <Button variant="ghost" onClick={() => setFilters({ group: null, type: null, name: '' })}>
              Clear filters
            </Button>
          </div>
        )}
      </Card>

      <Vanilla report={vanilla} onAdded={reload} />
    </div>
  );
}

function Chip({ on, count, onClick, children }: { on: boolean; count: number; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className={`chip tone-muted ${on ? 'on' : ''}`} aria-pressed={on} onClick={onClick}>
      {children}
      <span className="count">{count}</span>
    </button>
  );
}

/** "Add files" for a group's folder: uploads the selected XML files one by one. */
function UploadButton({ folder, onAdded }: { folder: string | undefined; onAdded: Reload }) {
  const input = useRef<HTMLInputElement>(null);
  const { run, pending } = useAction();

  const upload = async (target: string, selected: File[]) => {
    await run(async () => {
      const failed: string[] = [];
      for (const file of selected) {
        await api.addEconomyFile(target, file.name, await file.text()).catch((error: Error) => failed.push(error.message));
      }
      if (failed.length > 0) throw new Error(failed.join(' '));
    }, `${plural(selected.length, 'file')} added`);
    await onAdded();
  };

  return (
    <>
      <Button icon={UploadIcon} disabled={pending || !folder} onClick={() => input.current?.click()}>
        Add files
      </Button>
      <input
        ref={input}
        type="file"
        accept=".xml,text/xml"
        multiple
        hidden
        onChange={(event) => {
          const selected = [...(event.target.files ?? [])];
          event.target.value = '';
          if (folder && selected.length > 0) void upload(folder, selected);
        }}
      />
    </>
  );
}

/** With all groups shown, files are added after choosing their group. */
function AddToGroup({ groups, onAdded }: { groups: EconomyGroup[]; onAdded: Reload }) {
  const [folder, setFolder] = useState('');
  if (groups.length === 0) return null;

  return (
    <div className="strip row wrap">
      <select aria-label="Group to add files to" value={folder} onChange={(event) => setFolder(event.target.value)}>
        <option value="">Add files to …</option>
        {groups.map((group) => (
          <option key={group.folder} value={group.folder}>
            {group.title}
          </option>
        ))}
      </select>
      <UploadButton folder={folder || undefined} onAdded={onAdded} />
    </div>
  );
}

interface GroupStripProps {
  group: EconomyGroup;
  mods: EconomyGroup[];
  onChanged: Reload;
  onMoved: (folder: string) => void;
}

/** What can be done with the selected group. */
function GroupStrip({ group, mods, onChanged, onMoved }: GroupStripProps) {
  const [modId, setModId] = useState('');
  const { run, pending } = useAction();
  const confirm = useConfirm();
  const target = mods.find((mod) => mod.modId === modId);

  const add = async (path: string) => {
    if (await run(() => api.addShippedFile(group.modId!, path), `${fileName(path)} added`)) await onChanged();
  };

  const move = async () => {
    if (!target) return;
    const confirmed = await confirm({
      title: `Move all files to ${target.title}?`,
      message: (
        <>
          <code>{group.folder}/</code> → <code>{target.folder}/</code>, registered there in cfgeconomycore.xml.
        </>
      ),
      action: 'Move',
    });
    if (!confirmed) return;
    if (await run(() => api.moveEconomyFolder(group.folder, target.modId!), `Files moved to ${target.title}`)) {
      await onChanged();
      onMoved(target.folder);
    }
  };

  return (
    <div className="strip">
      <div className="row wrap">
        <span className="grow">
          <strong>
            <GroupName group={group} />
          </strong>{' '}
          {group.modId && <span className="hint mono">{group.folder}/</span>}
        </span>
        {!group.modId && mods.length > 0 && (
          <>
            <select aria-label="Mod to move the files to" value={modId} onChange={(event) => setModId(event.target.value)}>
              <option value="">Move to mod …</option>
              {mods.map((mod) => (
                <option key={mod.modId} value={mod.modId!}>
                  {mod.title}
                </option>
              ))}
            </select>
            <Button disabled={pending || !target} onClick={() => void move()}>
              Move
            </Button>
          </>
        )}
        <UploadButton folder={group.folder} onAdded={onChanged} />
      </div>

      {group.shipped.length > 0 && (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>In the Workshop download</th>
                <th>Loaded as</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {group.shipped.map((file) => (
                <tr key={file.path}>
                  <td className="mono">{file.path}</td>
                  {'type' in file ? (
                    <>
                      <td>{file.type}</td>
                      <td className="actions">
                        <Button variant="ghost" disabled={pending} onClick={() => void add(file.path)}>
                          Add
                        </Button>
                      </td>
                    </>
                  ) : (
                    <td colSpan={2}>
                      Merge into <code>{file.mergeInto}</code> by hand
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function FileTable({ files, groups, onChanged }: { files: EconomyFile[]; groups: EconomyGroup[]; onChanged: Reload }) {
  const { run, pending } = useAction();
  const confirm = useConfirm();
  const groupOf = new Map(groups.map((group) => [group.folder, group]));

  const remove = async (file: EconomyFile) => {
    const confirmed = await confirm({
      title: 'Remove this economy file?',
      message: (
        <>
          <code>
            {file.folder}/{file.name}
          </code>{' '}
          is deleted and unregistered from cfgeconomycore.xml.
        </>
      ),
      action: 'Remove',
      danger: true,
    });
    if (!confirmed) return;
    if (await run(() => api.removeEconomyFile(file.folder, file.name), 'File removed')) await onChanged();
  };

  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th>File</th>
            <th>Group</th>
            <th>Loaded as</th>
            <th className="num">Entries</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {files.map((file, index) => (
            <tr key={`${file.path}-${index}`}>
              <td className="mono">
                {file.name} {!file.exists && <span className="tag">missing</span>}
              </td>
              <td>
                <GroupName group={groupOf.get(file.folder)!} />
              </td>
              <td>{file.type}</td>
              <td className="num">{file.entries ?? '–'}</td>
              <td className="actions">
                {file.exists && (
                  <a className="button ghost" href={`#/config/files?path=${encodeURIComponent(file.path)}`}>
                    Open
                  </a>
                )}
                <Button variant="ghost-danger" disabled={pending} onClick={() => void remove(file)}>
                  Remove
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Vanilla({ report, onAdded }: { report: VanillaReport; onAdded: Reload }) {
  const [open, setOpen] = useState(false);
  const { run, pending } = useAction();
  const { references, missing } = report;

  const add = async () => {
    if (await run(() => api.addVanilla(), 'Missing vanilla items added')) await onAdded();
  };

  const actions = missing.length > 0 && (
    <>
      <Button variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide' : 'Show'}
      </Button>
      <Button icon={PlusIcon} disabled={pending} onClick={() => void add()}>
        Add
      </Button>
    </>
  );

  return (
    <Card title="Vanilla items" icon={ChestIcon} actions={actions}>
      {references.length === 0 ? (
        <Empty>No stock mission installed</Empty>
      ) : (
        <p className="status-line">{missing.length === 0 ? <Badge tone="ok">None missing</Badge> : <Badge tone="warn">{plural(missing.length, 'item')} missing</Badge>}</p>
      )}
      {open && missing.length > 0 && (
        <ul className="names mono">
          {missing.map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
      )}
    </Card>
  );
}
