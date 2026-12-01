import { lazy, Suspense, useEffect, useState } from 'react';
import type { ConfigFile } from '../../../../src/shared/types';
import { api, ApiError } from '../../api';
import { Button, Card, Empty, formatBytes, IconButton, Loading } from '../../components';
import { useConfirm } from '../../confirm';
import { useAction, useLoad, useNotify, useRouteQuery } from '../../hooks';
import { FileTreeIcon, PlusIcon, SaveIcon } from '../../icons';

// The editor is by far the largest part of the UI, so it loads only when a file is opened.
const CodeEditor = lazy(() => import('../../CodeEditor'));

/** Folders up to this depth start expanded. */
const OPEN_DEPTH = 2;

interface Folder {
  folders: Map<string, Folder>;
  files: ConfigFile[];
}

function buildTree(files: ConfigFile[]): Folder {
  const root: Folder = { folders: new Map(), files: [] };
  for (const file of files) {
    let folder = root;
    for (const part of file.path.split('/').slice(0, -1)) {
      if (!folder.folders.has(part)) folder.folders.set(part, { folders: new Map(), files: [] });
      folder = folder.folders.get(part)!;
    }
    folder.files.push(file);
  }
  return root;
}

const countFiles = (folder: Folder): number =>
  folder.files.length + [...folder.folders.values()].reduce((sum, child) => sum + countFiles(child), 0);

export function Files() {
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<string>();
  const { data: files, reload } = useLoad(api.files);
  const { run } = useAction();
  const requested = useRouteQuery().get('path');

  // A file opened by link.
  useEffect(() => {
    if (requested) setSelected(requested);
  }, [requested]);

  const current = files?.find((file) => file.path === selected);
  const matches = (path: string) => path.toLowerCase().includes(filter.toLowerCase());
  const shown = files?.filter((file) => matches(file.path));

  const create = async () => {
    const path = window.prompt('Path of the new file, relative to the server folder:', 'profiles/');
    if (!path) return;
    // An empty file is not well-formed XML or JSON yet, and is meant to be filled in.
    if (await run(() => api.writeFile(path, '', true), 'File created')) {
      await reload();
      setSelected(path);
    }
  };

  return (
    <div className="files">
      <Card title="Files" icon={FileTreeIcon} actions={<IconButton icon={PlusIcon} label="Create file" onClick={() => void create()} />}>
        <input type="search" aria-label="Filter files" placeholder="Filter" value={filter} onChange={(event) => setFilter(event.target.value)} />
        <div className="file-list">
          {!shown ? (
            <Loading />
          ) : shown.length === 0 ? (
            <Empty>No files</Empty>
          ) : (
            <Tree folder={buildTree(shown)} path="" depth={0} expandAll={filter !== ''} selected={selected} onSelect={setSelected} />
          )}
        </div>
      </Card>

      {current ? (
        <Editor key={current.path} file={current} onChanged={reload} onRemoved={() => setSelected(undefined)} />
      ) : (
        <Card>
          <Empty>No file selected</Empty>
        </Card>
      )}
    </div>
  );
}

interface TreeProps {
  folder: Folder;
  /** Path of the folder, ending in / below the root */
  path: string;
  depth: number;
  expandAll: boolean;
  selected?: string;
  onSelect: (path: string) => void;
}

function Tree({ folder, path, depth, expandAll, selected, onSelect }: TreeProps) {
  return (
    <>
      {[...folder.folders].map(([name, child]) => (
        <details key={name} open={expandAll || depth < OPEN_DEPTH || selected?.startsWith(`${path}${name}/`)}>
          <summary>
            {name} <span className="count">{countFiles(child)}</span>
          </summary>
          <div className="tree-children">
            <Tree folder={child} path={`${path}${name}/`} depth={depth + 1} expandAll={expandAll} selected={selected} onSelect={onSelect} />
          </div>
        </details>
      ))}
      {folder.files.map((file) => (
        <button
          key={file.path}
          type="button"
          className={`file ${file.path === selected ? 'on' : ''}`}
          aria-current={file.path === selected ? 'true' : undefined}
          onClick={() => onSelect(file.path)}
        >
          {file.path.split('/').at(-1)}
        </button>
      ))}
    </>
  );
}

interface EditorProps {
  file: ConfigFile;
  onChanged: () => Promise<void>;
  onRemoved: () => void;
}

function Editor({ file, onChanged, onRemoved }: EditorProps) {
  const [saved, setSaved] = useState<string>();
  const [draft, setDraft] = useState('');
  const { run, pending } = useAction();
  const confirm = useConfirm();
  const notify = useNotify();

  useEffect(() => {
    if (!file.editable) return;
    void run(async () => {
      const { content } = await api.readFile(file.path);
      setSaved(content);
      setDraft(content);
    });
  }, [file.path, file.editable, run]);

  const dirty = saved !== undefined && draft !== saved;

  /** XML or JSON that is not well-formed is refused at first; the problem is shown and can be overruled. */
  const save = async (force = false): Promise<void> => {
    const outcome: { rejected?: ApiError } = {};
    const ok = await run(() =>
      api.writeFile(file.path, draft, force).catch((error: unknown) => {
        if (!(error instanceof ApiError && error.status === 422)) throw error;
        outcome.rejected = error;
      }),
    );
    const { rejected } = outcome;
    if (rejected) {
      const confirmed = await confirm({ title: 'This file is not well-formed', message: rejected.message, action: 'Save anyway', danger: true });
      if (confirmed) await save(true);
      return;
    }
    if (!ok) return;
    notify('Saved');
    setSaved(draft);
    await onChanged();
  };

  const remove = async () => {
    const confirmed = await confirm({ title: 'Delete this file from the server?', message: <code>{file.path}</code>, action: 'Delete', danger: true });
    if (!confirmed) return;
    if (await run(() => api.deleteFile(file.path), 'File deleted')) {
      onRemoved();
      await onChanged();
    }
  };

  return (
    <Card
      title={<span className="mono">{file.path}</span>}
      actions={
        <>
          <span className="hint">{formatBytes(file.size)}</span>
          <Button variant="ghost-danger" disabled={pending} onClick={() => void remove()}>
            Delete
          </Button>
          <Button variant="primary" icon={SaveIcon} disabled={pending || !dirty} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      {!file.editable ? (
        <Empty>Too large or not text</Empty>
      ) : saved === undefined ? (
        <Loading />
      ) : (
        <Suspense fallback={<Loading />}>
          <CodeEditor label={file.path} path={file.path} value={draft} onChange={setDraft} onSave={() => dirty && void save()} />
        </Suspense>
      )}
    </Card>
  );
}
