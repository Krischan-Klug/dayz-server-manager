import { lazy, useCallback, useEffect, useRef, useState } from 'react';
import type { ConfigFile } from '../../../../src/shared/types';
import type { EditorHandle } from '../../CodeEditor';
import { api, ApiError } from '../../api';
import { Button, Card, Empty, formatBytes, IconButton, Lazy, Loading, RetryBanner } from '../../components';
import { useConfirm, useConfirmDiscard, usePrompt } from '../../confirm';
import { messageOf, useAction, useLoad, useNotify } from '../../hooks';
import { FileTreeIcon, PlusIcon, SaveIcon } from '../../icons';
import { useRouteQuery, useUnsaved } from '../../navigation';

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
  const { data: files, error, reload } = useLoad(api.files);
  const { run } = useAction();
  const prompt = usePrompt();
  const confirmDiscard = useConfirmDiscard();
  const requested = useRouteQuery().get('path');

  // A file opened by link.
  useEffect(() => {
    if (requested) setSelected(requested);
  }, [requested]);

  const current = files?.find((file) => file.path === selected);
  const matches = (path: string) => path.toLowerCase().includes(filter.toLowerCase());
  const shown = files?.filter((file) => matches(file.path));

  const open = async (path: string) => {
    if (path !== selected && (await confirmDiscard())) setSelected(path);
  };

  const create = async () => {
    const path = await prompt({
      title: 'New file',
      label: 'Path',
      help: 'Relative to the server folder, in the mission or in profiles/.',
      initial: 'profiles/',
      action: 'Create',
      required: true,
    });
    if (!path || !(await confirmDiscard())) return;
    // An empty file is not well-formed XML or JSON yet, and is meant to be filled in.
    if (await run(() => api.writeFile(path, '', true), 'File created')) {
      await reload();
      setSelected(path);
    }
  };

  return (
    <div className="files">
      <Card title="Files" icon={FileTreeIcon} actions={<IconButton icon={PlusIcon} label="New file" onClick={() => void create()} />}>
        <input type="search" aria-label="Filter files" placeholder="Filter" value={filter} onChange={(event) => setFilter(event.target.value)} />
        {error && <RetryBanner error={error} onRetry={() => void reload()} />}
        <div className="file-list">
          {!shown ? (
            !error && <Loading />
          ) : shown.length === 0 ? (
            <Empty>No files</Empty>
          ) : (
            <Tree folder={buildTree(shown)} path="" depth={0} expandAll={filter !== ''} selected={selected} onSelect={(path) => void open(path)} />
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
  const [loaded, setLoaded] = useState<string>();
  const [loadError, setLoadError] = useState<string>();
  const [dirty, setDirty] = useState(false);
  const editor = useRef<EditorHandle>(null);
  const { run, pending } = useAction();
  const confirm = useConfirm();
  const notify = useNotify();
  useUnsaved(dirty);

  const load = useCallback(async () => {
    setLoadError(undefined);
    try {
      setLoaded((await api.readFile(file.path)).content);
    } catch (error) {
      setLoadError(messageOf(error));
    }
  }, [file.path]);

  useEffect(() => {
    if (file.editable) void load();
  }, [file.editable, load]);

  /** XML or JSON that is not well-formed is refused at first; the problem is shown and can be overruled. */
  const save = async (force = false): Promise<void> => {
    const snapshot = editor.current?.snapshot();
    if (!snapshot) return;
    const outcome: { rejected?: ApiError } = {};
    const ok = await run(() =>
      api.writeFile(file.path, snapshot.text, force).catch((error: unknown) => {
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
    snapshot.saved();
    await onChanged();
  };

  const remove = async () => {
    const confirmed = await confirm({ title: 'Delete this file from the server?', message: <code>{file.path}</code>, action: 'Delete', danger: true });
    if (!confirmed) return;
    if (await run(() => api.deleteFile(file.path), 'File deleted')) {
      setDirty(false);
      onRemoved();
      await onChanged();
    }
  };

  return (
    <Card
      title={<span className="mono">{file.path}</span>}
      actions={
        <>
          <Button variant="ghost-danger" disabled={pending} onClick={() => void remove()}>
            Delete
          </Button>
          <span className="separator" />
          <span className="hint">{dirty ? 'Unsaved changes' : formatBytes(file.size)}</span>
          {dirty && (
            <Button variant="ghost" disabled={pending} onClick={() => editor.current?.discard()}>
              Discard
            </Button>
          )}
          <Button variant="primary" icon={SaveIcon} disabled={pending || !dirty} onClick={() => void save()}>
            {pending ? 'Saving …' : 'Save'}
          </Button>
        </>
      }
    >
      {!file.editable ? (
        <Empty>Too large or not text</Empty>
      ) : loadError ? (
        <RetryBanner error={loadError} onRetry={() => void load()} />
      ) : loaded === undefined ? (
        <Loading />
      ) : (
        <Lazy>
          <CodeEditor label={file.path} path={file.path} initial={loaded} handle={editor} onDirty={setDirty} onSave={() => dirty && !pending && void save()} />
        </Lazy>
      )}
    </Card>
  );
}
