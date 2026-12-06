import { useState } from 'react';
import { formatBytes, plural } from '../../../../../src/shared/format';
import type { EconomyPreview } from '../../../../../src/shared/types';
import { api } from '../../../api';
import { useLoad } from '../../../async';
import { Badge, Banner, Button, Field, Loaded } from '../../../components';
import { Dialog } from '../../../dialog';

function KindBadge({ kind }: Pick<EconomyPreview, 'kind'>) {
  if (!kind) return <Badge tone="error">Not an economy file</Badge>;
  if ('mergeInto' in kind) return <Badge tone="warn">Merge into {kind.mergeInto} by hand</Badge>;
  return <Badge tone="ok">Loads as {kind.type}</Badge>;
}

/** What a file is and holds, and why adding it would not work, with its text. Shared by every place that previews a file. */
function PreviewView({ preview }: { preview: EconomyPreview }) {
  const mergeByHand = preview.kind !== null && 'mergeInto' in preview.kind;
  return (
    <div className="stack">
      <div className="row wrap">
        <KindBadge kind={preview.kind} />
        {preview.entries !== null && (
          <span className="hint">
            {preview.entries} {preview.entries === 1 ? 'entry' : 'entries'}
          </span>
        )}
        <span className="hint">{formatBytes(preview.size)}</span>
      </div>
      {/* A file to merge by hand is refused by design; its badge says so. */}
      {preview.refusal && !mergeByHand && <Banner kind="warn">{preview.refusal}</Banner>}
      <pre className="code-box preview-text" tabIndex={0} aria-label={`Content of ${preview.name}`}>
        {preview.text}
      </pre>
      {preview.truncated && <p className="hint">Only the beginning of the file is shown.</p>}
    </div>
  );
}

interface ShippedPreviewProps {
  modId: string;
  /** Path inside the mod's download */
  path: string;
  /** Adds the file; the dialog offers it only when adding would work */
  onAdd?: () => void;
  onClose: () => void;
}

/** A file of a mod's Workshop download, read before it is added: also the ones that have to be merged by hand. */
export function ShippedPreviewDialog({ modId, path, onAdd, onClose }: ShippedPreviewProps) {
  const preview = useLoad(() => api.previewShippedFile(modId, path));
  return (
    <Dialog title={<span className="mono">{path}</span>} wide onClose={onClose}>
      <Loaded state={preview}>{(data) => <PreviewView preview={data} />}</Loaded>
      <div className="row right">
        <Button data-autofocus onClick={onClose}>
          Close
        </Button>
        {onAdd && preview.data && !preview.data.refusal && (
          <Button variant="primary" onClick={onAdd}>
            Add
          </Button>
        )}
      </div>
    </Dialog>
  );
}

/** A file picked from the computer, read in the browser. */
export interface PickedFile {
  name: string;
  content: string;
}

interface UploadPreviewProps {
  /** The mod the files are added to, or null for misc */
  modId: string | null;
  files: PickedFile[];
  pending: boolean;
  /** Adds these files: the ones that would work */
  onAdd: (files: PickedFile[]) => void;
  onClose: () => void;
}

/** The files picked for "Add files", one at a time, before any of them is added. */
export function UploadPreviewDialog({ modId, files, pending, onAdd, onClose }: UploadPreviewProps) {
  const previews = useLoad(() => Promise.all(files.map((file) => api.previewEconomyFile(modId, file.name, file.content))));
  const [selected, setSelected] = useState(0);
  const loaded = previews.data;
  const addable = loaded ? files.filter((_, index) => !loaded[index]!.refusal) : [];

  return (
    <Dialog title={files.length === 1 ? <span className="mono">{files[0]!.name}</span> : 'Add economy files'} wide onClose={onClose}>
      <Loaded state={previews}>
        {(data) => (
          <>
            {files.length > 1 && (
              <Field label="File" width="m">
                <select value={selected} onChange={(event) => setSelected(Number(event.target.value))}>
                  {files.map((file, index) => (
                    <option key={index} value={index}>
                      {file.name}
                      {data[index]!.refusal ? ' (cannot be added)' : ''}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <PreviewView preview={data[selected]!} />
          </>
        )}
      </Loaded>
      <div className="row right">
        <Button data-autofocus onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" disabled={pending || addable.length === 0} onClick={() => onAdd(addable)}>
          {addable.length === files.length ? `Add ${plural(files.length, 'file')}` : `Add ${addable.length} of ${files.length}`}
        </Button>
      </div>
    </Dialog>
  );
}
