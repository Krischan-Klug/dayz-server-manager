import { useRef } from 'react';
import type { ContentDiff } from '../../../src/shared/types';
import { api } from '../api';
import { Button, Card, Empty, formatBytes, formatDateTime, Loading } from '../components';
import { useConfirm } from '../confirm';
import { useAction, useLoad } from '../hooks';
import { DownloadIcon, HistoryIcon, PlusIcon, TransferIcon, UploadIcon } from '../icons';

export function ExportImport() {
  const { data: packages, reload: reloadPackages } = useLoad(api.packages);
  const { data: staged, setData: setStaged } = useLoad(api.staged);
  const { run, pending } = useAction();
  const confirm = useConfirm();
  const fileInput = useRef<HTMLInputElement>(null);

  const exportNow = () =>
    run(async () => {
      const created = await api.createPackage('export');
      await reloadPackages();
      window.location.href = api.packageUrl(created.name);
    });

  const stage = (load: () => Promise<{ diff: ContentDiff | null }>) => run(async () => setStaged(await load()));

  const discard = async () => {
    if (await run(api.discardStaged)) setStaged({ diff: null });
  };

  const apply = async () => {
    const confirmed = await confirm({
      title: 'Apply this package?',
      message:
        "Replaces mission, mods, serverDZ.cfg entries and mission files, and writes the package's profiles/ files onto the server. Other files in profiles/ stay. The current configuration is saved to the history first.",
      action: 'Apply',
    });
    if (!confirmed) return;
    if (await run(api.applyStaged, 'Package applied')) {
      setStaged({ diff: null });
      await reloadPackages();
    }
  };

  const remove = async (name: string) => {
    const confirmed = await confirm({ title: 'Delete this package?', message: <code>{name}</code>, action: 'Delete', danger: true });
    if (!confirmed) return;
    await run(() => api.deletePackage(name), 'Package deleted');
    await reloadPackages();
  };

  const snapshot = async () => {
    await run(() => api.createPackage(), 'Snapshot created');
    await reloadPackages();
  };

  return (
    <div className="stack">
      <Card
        title="Config package"
        icon={TransferIcon}
        actions={
          <>
            <Button icon={UploadIcon} disabled={pending} onClick={() => fileInput.current?.click()}>
              Import
            </Button>
            <Button icon={DownloadIcon} disabled={pending} onClick={() => void exportNow()}>
              Export
            </Button>
          </>
        }
      >
        <input
          ref={fileInput}
          type="file"
          accept=".gz,.tgz,application/gzip"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void stage(() => api.stageUpload(file));
          }}
        />
        {staged?.diff ? (
          <>
            <Diff diff={staged.diff} />
            <div className="row card-foot">
              <Button variant="ghost" disabled={pending} onClick={() => void discard()}>
                Discard
              </Button>
              <Button variant="primary" disabled={pending} onClick={() => void apply()}>
                Apply
              </Button>
            </div>
          </>
        ) : (
          <Empty>No package imported</Empty>
        )}
      </Card>

      <Card
        title="History"
        icon={HistoryIcon}
        actions={
          <Button icon={PlusIcon} disabled={pending} onClick={() => void snapshot()}>
            Create snapshot
          </Button>
        }
      >
        {!packages ? (
          <Loading />
        ) : packages.length === 0 ? (
          <Empty>No packages</Empty>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Created</th>
                  <th>File</th>
                  <th className="num">Size</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {packages.map((item) => (
                  <tr key={item.name}>
                    <td>{formatDateTime(item.createdAt)}</td>
                    <td className="mono">{item.name}</td>
                    <td className="num">{formatBytes(item.size)}</td>
                    <td className="actions">
                      <a className="button ghost" href={api.packageUrl(item.name)}>
                        <DownloadIcon />
                        Download
                      </a>
                      <Button variant="ghost" disabled={pending} onClick={() => void stage(() => api.stagePackage(item.name))}>
                        Restore
                      </Button>
                      <Button variant="ghost-danger" disabled={pending} onClick={() => void remove(item.name)}>
                        Delete
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

function Diff({ diff }: { diff: ContentDiff }) {
  const groups = [
    { label: 'Added', kind: 'added', files: diff.added },
    { label: 'Changed', kind: 'changed', files: diff.changed },
    { label: 'Removed', kind: 'removed', files: diff.removed },
  ].filter((group) => group.files.length > 0);

  if (groups.length === 0 && !diff.settingsChanged) return <Empty>No differences</Empty>;
  return (
    <div className="diff-groups">
      {diff.settingsChanged && <p>Mission, mods or serverDZ.cfg entries differ.</p>}
      {groups.map((group) => (
        <details key={group.kind} open>
          <summary>
            {group.label} <span className="count">{group.files.length}</span>
          </summary>
          <ul className={`diff ${group.kind}`}>
            {group.files.map((file) => (
              <li key={file} className="file-path">
                {file}
              </li>
            ))}
          </ul>
        </details>
      ))}
    </div>
  );
}
