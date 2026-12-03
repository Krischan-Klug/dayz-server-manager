import { useCallback, useEffect, useRef, useState } from 'react';
import { formatBytes, messageOf } from '../../../../src/shared/format';
import type { ConfigFile } from '../../../../src/shared/types';
import type { EditorHandle } from '../../CodeEditor';
import { api, ApiError, isStale } from '../../api';
import { useAction, useLoad, useNotify } from '../../async';
import { Banner, Button, Card, CodeEditor, CompareView, Empty, IconButton, isUp, Loading, RetryBanner } from '../../components';
import { CompareDialog, useConfirm, usePrompt } from '../../confirm';
import { FileTreeIcon, PlusIcon, SaveIcon } from '../../icons';
import { replaceRouteQuery, useRouteQuery, useUnsaved } from '../../navigation';
import { useStatusOf } from '../../status';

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

/**
 * Opens a file. Which file is open is the `path` of the route's query and nothing else: opening
 * one is a step in the browser's history like a link to it, so the router asks about unsaved
 * changes here as it does for Back, Forward and every other way of leaving the open file.
 */
const openFile = (path: string) => {
  window.location.hash = `#/config/files?path=${encodeURIComponent(path)}`;
};

/** After the open file was deleted: its history entry becomes the page without a file, instead of one that finds nothing. */
const closeFile = () => replaceRouteQuery(new URLSearchParams());

export function Files() {
  const [filter, setFilter] = useState('');
  const { data: files, error, reload } = useLoad(api.files);
  const { run } = useAction();
  const prompt = usePrompt();
  const selected = useRouteQuery().get('path') ?? undefined;

  const current = files?.find((file) => file.path === selected);
  const matches = (path: string) => path.toLowerCase().includes(filter.toLowerCase());
  const shown = files?.filter((file) => matches(file.path));

  const create = async () => {
    const path = await prompt({
      title: 'New file',
      label: 'Path',
      help: 'Relative to the server folder, in the mission or in profiles/.',
      initial: 'profiles/',
      action: 'Create',
      required: true,
      problem: (text) => (files?.some((file) => file.path === text) ? 'This file exists already; open it in the list.' : undefined),
    });
    if (!path) return;
    // Only creates: the manager refuses a path that exists. An empty file is not well-formed XML
    // or JSON yet, and is meant to be filled in.
    if (await run(() => api.writeFile(path, '', null, true), 'File created')) {
      await reload();
      openFile(path);
    }
  };

  return (
    <div className="files fill">
      <Card title="Files" icon={FileTreeIcon} actions={<IconButton icon={PlusIcon} label="New file" onClick={() => void create()} />}>
        <input type="search" aria-label="Filter files" placeholder="Filter" value={filter} onChange={(event) => setFilter(event.target.value)} />
        {error && <RetryBanner error={error} onRetry={() => void reload()} />}
        <div className="file-list">
          {!shown ? (
            !error && <Loading />
          ) : shown.length === 0 ? (
            <Empty>No files</Empty>
          ) : (
            <Tree folder={buildTree(shown)} path="" depth={0} expandAll={filter !== ''} selected={selected} onSelect={(path) => path !== selected && openFile(path)} />
          )}
        </div>
      </Card>

      {current ? (
        <Editor key={current.path} file={current} onChanged={reload} onRemoved={closeFile} />
      ) : (
        <Card>
          <Empty>{selected && files ? 'File not found' : 'No file selected'}</Empty>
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

/** What a save ran into besides success or a toast */
type Refusal = { kind: 'malformed'; message: string } | { kind: 'stale'; disk: string };

function Editor({ file, onChanged, onRemoved }: EditorProps) {
  const [loaded, setLoaded] = useState<string>();
  const [loadError, setLoadError] = useState<string>();
  const [dirty, setDirty] = useState(false);
  /** The version on disk changed since it was loaded; it is the saved text now, the typed one is kept */
  const [changedOnDisk, setChangedOnDisk] = useState<string>();
  const [comparing, setComparing] = useState<string>();
  /** The revision the saved text has on disk; a save replaces only that one */
  const revision = useRef<string>(null);
  const editor = useRef<EditorHandle>(null);
  const { run, pending } = useAction();
  const confirm = useConfirm();
  const notify = useNotify();
  const running = useStatusOf(({ status }) => (status ? isUp(status) : false));
  useUnsaved(dirty);

  const load = useCallback(async () => {
    setLoadError(undefined);
    try {
      const text = await api.readFile(file.path);
      revision.current = text.revision;
      setLoaded(text.content);
    } catch (error) {
      setLoadError(messageOf(error));
    }
  }, [file.path]);

  useEffect(() => {
    if (file.editable) void load();
  }, [file.editable, load]);

  /**
   * XML or JSON that is not well-formed is refused at first; the problem is shown and can be
   * overruled. A file changed on disk meanwhile is refused too: like the config forms, the version
   * on disk becomes the saved one and the typed text stays, to compare and save again.
   */
  const save = async (force = false): Promise<void> => {
    const snapshot = editor.current?.snapshot();
    if (!snapshot) return;
    let refusal: Refusal | undefined;
    const ok = await run(async () => {
      try {
        revision.current = (await api.writeFile(file.path, snapshot.text, revision.current, force)).revision;
      } catch (error) {
        if (error instanceof ApiError && error.status === 422) refusal = { kind: 'malformed', message: error.message };
        else if (isStale(error)) {
          const disk = await api.readFile(file.path);
          revision.current = disk.revision;
          refusal = { kind: 'stale', disk: disk.content };
        } else throw error;
      }
    });
    if (!ok) return;
    if (refusal?.kind === 'malformed') {
      const confirmed = await confirm({ title: 'This file is not well-formed', message: refusal.message, action: 'Save anyway', danger: true });
      if (confirmed) await save(true);
      return;
    }
    if (refusal?.kind === 'stale') {
      editor.current?.setSaved(refusal.disk);
      setChangedOnDisk(refusal.disk);
      return;
    }
    notify('Saved');
    snapshot.saved();
    setChangedOnDisk(undefined);
    await onChanged();
  };

  const discard = () => {
    editor.current?.discard();
    setChangedOnDisk(undefined);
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
            <Button variant="ghost" disabled={pending} onClick={discard}>
              Discard
            </Button>
          )}
          <Button variant="primary" icon={SaveIcon} disabled={pending || !dirty} onClick={() => void save()}>
            {pending ? 'Saving …' : 'Save'}
          </Button>
        </>
      }
    >
      {running && file.path.startsWith('profiles/') && (
        <Banner kind="warn">The server is running: mods rewrite their files in profiles/ while it runs. Change this file while the server is stopped.</Banner>
      )}
      {changedOnDisk !== undefined && dirty && (
        <Banner kind="warn">
          <div className="row wrap">
            <span className="grow">Changed on the server since it was opened. Your text is kept; saving it replaces that version.</span>
            <Button variant="ghost" onClick={() => setComparing(editor.current?.snapshot().text)}>
              Compare
            </Button>
            <Button variant="ghost" onClick={discard}>
              Reload
            </Button>
          </div>
        </Banner>
      )}
      {!file.editable ? (
        <Empty>Too large or not text</Empty>
      ) : loadError ? (
        <RetryBanner error={loadError} onRetry={() => void load()} />
      ) : loaded === undefined ? (
        <Loading />
      ) : (
        <CodeEditor label={file.path} path={file.path} initial={loaded} handle={editor} onDirty={setDirty} onSave={() => dirty && !pending && void save()} />
      )}
      {comparing !== undefined && changedOnDisk !== undefined && (
        <CompareDialog path={file.path} labels={['On the server', 'Yours']} onClose={() => setComparing(undefined)}>
          <CompareView path={file.path} current={changedOnDisk} next={comparing} />
        </CompareDialog>
      )}
    </Card>
  );
}
