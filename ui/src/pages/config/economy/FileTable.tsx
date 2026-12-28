import { useState } from 'react';
import { messageOf, plural } from '../../../../../src/shared/format';
import type { EconomyFile, EconomyOverview, ShippedFile } from '../../../../../src/shared/types';
import { api } from '../../../api';
import { useAction } from '../../../async';
import { Badge, Button, ButtonLink, UploadButton } from '../../../components';
import { useConfirm } from '../../../dialog';
import { useConfig } from '../../../session';
import { ShippedPreviewDialog, UploadPreviewDialog, type PickedFile } from './Preview';

/** After a change: takes the overview it answered with, or without one loads it again. */
export type Changed = (overview?: EconomyOverview) => void;

const fileName = (path: string) => path.split('/').at(-1)!;

/** A shipped list the mod's own list of that type replaces: shown, but nothing to act on. */
export const isReplaced = (file: ShippedFile) => 'type' in file && file.replaced;

interface FileTableProps {
  /** The folder the registered files lie in */
  folder: string;
  files: EconomyFile[];
  /** The mod whose download ships `shipped` */
  modId?: string;
  /** Files of the mod's download that are not added */
  shipped?: ShippedFile[];
  onChanged: Changed;
}

/**
 * The registered files of a folder, then what the mod ships and does not load. What needs
 * attention is in the warning colour: a missing file, a shipped one not loaded or to merge by hand.
 * Shipped lists the mod's own list replaces come last, muted.
 */
export function FileTable({ folder, files, modId, shipped = [], onChanged }: FileTableProps) {
  const { run, pending } = useAction();
  const confirm = useConfirm();
  const { reload: reloadConfig } = useConfig();
  const [viewing, setViewing] = useState<string | null>(null);
  // Files marked as not used are left out of the table, so it shows what there still is to decide on.
  const [showUnused, setShowUnused] = useState(false);

  // A file that exists is deleted; a missing one only loses its entry in cfgeconomycore.xml.
  const remove = async (file: EconomyFile) => {
    const path = (
      <code>
        {folder}/{file.name}
      </code>
    );
    const confirmed = await confirm(
      file.exists
        ? { title: 'Delete this economy file?', message: <>{path} is deleted and unregistered from cfgeconomycore.xml.</>, action: 'Delete', danger: true }
        : { title: 'Remove this entry?', message: <>{path} is unregistered from cfgeconomycore.xml.</>, action: 'Remove' },
    );
    if (confirmed && (await run(() => api.removeEconomyFile(folder, file.name), file.exists ? 'File deleted' : 'Entry removed'))) onChanged();
  };

  const add = async (path: string) => {
    if (modId) await run(async () => onChanged(await api.addShippedFile(modId, path)), `${fileName(path)} added`);
  };
  const mark = async (path: string, unused: boolean) => {
    if (!modId) return;
    const marked = await run(async () => onChanged(await api.setEconomyFileUnused(modId, path, unused)), `${fileName(path)} ${unused ? 'marked as not used' : 'used again'}`);
    // The mark is kept in content.yaml: without its new revision, the next save of a content form would be refused.
    if (marked) await reloadConfig();
  };
  const open = shipped.filter((file) => !file.unused && !isReplaced(file));
  const replaced = shipped.filter((file) => !file.unused && isReplaced(file));
  const unused = shipped.filter((file) => file.unused);
  const listed = [...open, ...replaced, ...(showUnused ? unused : [])];

  return (
    <>
      <div className="table-scroll" hidden={files.length === 0 && listed.length === 0 && unused.length > 0}>
        <table className="file-table">
          <thead>
            <tr>
              <th>File</th>
              <th>Status</th>
              <th>Kind</th>
              <th className="num">Entries</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {files.map((file, index) => (
              <tr key={`${file.name}-${index}`}>
                <td>
                  <span className="mono" title={file.path}>
                    {file.name}
                  </span>
                </td>
                <td>{file.exists ? <Badge tone="ok">Loaded</Badge> : <Badge tone="warn">File missing</Badge>}</td>
                <td>
                  <span className="tag">{file.type}</span>
                </td>
                <td className="num">{file.entries ?? '–'}</td>
                <td className="actions">
                  {file.exists && (
                    <ButtonLink variant="ghost" href={`#/config/files?path=${encodeURIComponent(file.path)}`}>
                      Open
                    </ButtonLink>
                  )}
                  <Button variant={file.exists ? 'ghost-danger' : 'ghost'} disabled={pending} onClick={() => void remove(file)}>
                    {file.exists ? 'Delete' : 'Remove'}
                  </Button>
                </td>
              </tr>
            ))}
            {listed.map((file) => (
              <tr key={file.path} className={file.unused || isReplaced(file) ? 'replaced' : undefined}>
                <td>
                  <span className="mono" title={file.path}>
                    {file.path}
                  </span>
                </td>
                {file.unused ? (
                  <>
                    <td>
                      <Badge tone="muted" title="Hidden from the list unless you show these files">
                        Not used
                      </Badge>
                    </td>
                    <td>
                      <span className="tag">{'type' in file ? file.type : 'merge'}</span>
                    </td>
                    <td className="num">{'type' in file ? (file.entries ?? '–') : '–'}</td>
                    <td className="actions">
                      <Button variant="ghost" onClick={() => setViewing(file.path)}>
                        View
                      </Button>
                      <Button variant="ghost" disabled={pending} onClick={() => void mark(file.path, false)}>
                        Use again
                      </Button>
                    </td>
                  </>
                ) : 'type' in file ? (
                  <>
                    <td>
                      {file.replaced ? (
                        <Badge tone="muted" title="This mod's folder loads a list of your own of this kind">
                          Replaced
                        </Badge>
                      ) : (
                        <Badge tone="warn">Not loaded</Badge>
                      )}
                    </td>
                    <td>
                      <span className="tag">{file.type}</span>
                    </td>
                    <td className="num">{file.entries ?? '–'}</td>
                    <td className="actions">
                      <Button variant="ghost" onClick={() => setViewing(file.path)}>
                        View
                      </Button>
                      <Button variant="ghost" disabled={pending} onClick={() => void add(file.path)}>
                        Add
                      </Button>
                      <Button variant="ghost" disabled={pending} onClick={() => void mark(file.path, true)}>
                        Not used
                      </Button>
                    </td>
                  </>
                ) : (
                  <>
                    <td />
                    <td colSpan={2} className="warn-text">
                      Merge into <code>{file.mergeInto}</code> by hand
                    </td>
                    <td className="actions">
                      <Button variant="ghost" onClick={() => setViewing(file.path)}>
                        View
                      </Button>
                      <Button variant="ghost" disabled={pending} onClick={() => void mark(file.path, true)}>
                        Not used
                      </Button>
                    </td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {viewing !== null && modId && (
          <ShippedPreviewDialog
            modId={modId}
            path={viewing}
            onAdd={() => {
              setViewing(null);
              void add(viewing);
            }}
            onClose={() => setViewing(null)}
          />
        )}
      </div>
      {unused.length > 0 && (
        <Button variant="ghost" aria-expanded={showUnused} onClick={() => setShowUnused(!showUnused)}>
          {showUnused ? '▾' : '▸'} {unused.length} not used
        </Button>
      )}
    </>
  );
}

/**
 * "Add files": reads the selected XML files in the browser and shows them in a preview, where the
 * ones that would work are added one by one into a mod's folder, or into misc for null.
 */
export function AddFilesButton({ modId, onAdded }: { modId: string | null; onAdded: Changed }) {
  const { run, pending } = useAction();
  const [picked, setPicked] = useState<PickedFile[] | null>(null);

  const upload = async (selected: PickedFile[]) => {
    /** The answer to the last file that went in */
    let latest: EconomyOverview | undefined;
    await run(async () => {
      const failed: string[] = [];
      for (const file of selected) {
        try {
          latest = await api.addEconomyFile(modId, file.name, file.content);
        } catch (error) {
          failed.push(messageOf(error));
        }
      }
      if (failed.length > 0) throw new Error(failed.join(' '));
    }, `${plural(selected.length, 'file')} added`);
    // Also when some went in before one failed.
    if (latest) onAdded(latest);
    // Closed in any case: a failure is a toast, and what went in is no longer what the previews showed.
    setPicked(null);
  };

  return (
    <>
      <UploadButton
        variant="ghost"
        accept=".xml,text/xml"
        multiple
        disabled={pending}
        onFiles={(selected) => void Promise.all(selected.map(async (file) => ({ name: file.name, content: await file.text() }))).then(setPicked)}
      >
        Add files
      </UploadButton>
      {picked && <UploadPreviewDialog modId={modId} files={picked} pending={pending} onAdd={(files) => void upload(files)} onClose={() => setPicked(null)} />}
    </>
  );
}
