import { useRef } from 'react';
import { plural } from '../../../../../src/shared/format';
import type { EconomyFile, ShippedFile } from '../../../../../src/shared/types';
import { api } from '../../../api';
import { useAction } from '../../../async';
import { Badge, Button, ButtonLink } from '../../../components';
import { useConfirm } from '../../../confirm';
import { UploadIcon } from '../../../icons';

/** Reloads the overview after a change. */
export type Reload = () => Promise<void>;

const fileName = (path: string) => path.split('/').at(-1)!;

interface FileTableProps {
  /** The folder the registered files lie in */
  folder: string;
  files: EconomyFile[];
  /** The mod whose download ships `shipped` */
  modId?: string;
  /** Files of the mod's download that are not added */
  shipped?: ShippedFile[];
  onChanged: Reload;
}

/**
 * The registered files of a folder, then what the mod ships and does not load. What needs
 * attention is in the warning colour: a missing file, a shipped one not loaded or to merge by hand.
 */
export function FileTable({ folder, files, modId, shipped = [], onChanged }: FileTableProps) {
  const { run, pending } = useAction();
  const confirm = useConfirm();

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
    if (confirmed && (await run(() => api.removeEconomyFile(folder, file.name), file.exists ? 'File deleted' : 'Entry removed'))) await onChanged();
  };

  const add = async (path: string) => {
    if (modId && (await run(() => api.addShippedFile(modId, path), `${fileName(path)} added`))) await onChanged();
  };

  return (
    <div className="table-scroll">
      <table className="file-table">
        <thead>
          <tr>
            <th>File</th>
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
                </span>{' '}
                {!file.exists && <Badge tone="warn">File missing</Badge>}
              </td>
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
          {shipped.map((file) => (
            <tr key={file.path}>
              <td>
                <span className="mono" title={file.path}>
                  {file.path}
                </span>{' '}
                {'type' in file && <Badge tone="warn">Not loaded</Badge>}
              </td>
              {'type' in file ? (
                <>
                  <td>
                    <span className="tag">{file.type}</span>
                  </td>
                  <td className="num">–</td>
                  <td className="actions">
                    <Button variant="ghost" disabled={pending} onClick={() => void add(file.path)}>
                      Add
                    </Button>
                  </td>
                </>
              ) : (
                <td colSpan={3} className="warn-text">
                  Merge into <code>{file.mergeInto}</code> by hand
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** "Add files": uploads the selected XML files one by one into a mod's folder, or into misc for null. */
export function UploadButton({ modId, onAdded }: { modId: string | null; onAdded: Reload }) {
  const input = useRef<HTMLInputElement>(null);
  const { run, pending } = useAction();

  const upload = async (selected: File[]) => {
    await run(async () => {
      const failed: string[] = [];
      for (const file of selected) {
        await api.addEconomyFile(modId, file.name, await file.text()).catch((error: Error) => failed.push(error.message));
      }
      if (failed.length > 0) throw new Error(failed.join(' '));
    }, `${plural(selected.length, 'file')} added`);
    // Some may have gone in before one failed.
    await onAdded();
  };

  return (
    <>
      <Button variant="ghost" icon={UploadIcon} disabled={pending} onClick={() => input.current?.click()}>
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
          if (selected.length > 0) void upload(selected);
        }}
      />
    </>
  );
}
