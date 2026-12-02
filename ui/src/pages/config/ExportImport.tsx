import { lazy, useEffect, useRef, useState, type ReactNode } from 'react';
import type { ApplyRequest, FileComparison, ModListChange, PackagePreview, SettingChange } from '../../../../src/shared/types';
import { api } from '../../api';
import { Badge, Button, Card, Check, Empty, formatBytes, formatDateTime, Help, Lazy, Loading, RetryBanner } from '../../components';
import { Dialog, useConfirm } from '../../confirm';
import { useAction, useConfig, useLoad, useServerOperation, useStatusOf } from '../../hooks';
import { DownloadIcon, HistoryIcon, PlusIcon, TransferIcon, UploadIcon } from '../../icons';

// The comparison view loads only when it is opened, like the editor.
const CompareView = lazy(() => import('../../CompareView'));

export function ExportImport() {
  const server = useStatusOf(({ status }) => ({ busy: status?.busy ?? false, running: status?.state !== 'stopped' }));
  const { data: packages, error: packagesError, reload: reloadPackages } = useLoad(api.packages);
  const { data: staged, error: stagedError, setData: setStaged, reload: reloadStaged } = useLoad(api.staged);
  const { reload: reloadConfig } = useConfig();
  const { run, pending } = useAction();
  const operation = useServerOperation(() => {
    void reloadPackages();
    void reloadStaged();
    // An applied package changed the content.
    void reloadConfig();
  });
  const confirm = useConfirm();
  const fileInput = useRef<HTMLInputElement>(null);
  const busy = pending || operation.running || server.busy;

  const exportNow = () =>
    run(async () => {
      const created = await api.createPackage('export');
      await reloadPackages();
      window.location.href = api.packageUrl(created.name);
    });

  const stage = (load: () => Promise<{ preview: PackagePreview | null }>) => run(async () => setStaged(await load()));

  const discard = async () => {
    if (await run(api.discardStaged)) setStaged({ preview: null });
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
            <Button icon={UploadIcon} disabled={busy} onClick={() => fileInput.current?.click()}>
              Import
            </Button>
            <Button icon={DownloadIcon} disabled={busy} onClick={() => void exportNow()}>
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
        {stagedError && <RetryBanner error={stagedError} onRetry={() => void reloadStaged()} />}
        {staged?.preview ? (
          <Preview
            key={JSON.stringify(staged.preview.manifest)}
            preview={staged.preview}
            busy={busy}
            running={server.running}
            onDiscard={() => void discard()}
            onApply={(selection) => void operation.start(() => api.applyStaged(selection), 'Package applied')}
          />
        ) : (
          !stagedError && <Empty>No package staged</Empty>
        )}
      </Card>

      <Card
        title="History"
        icon={HistoryIcon}
        actions={
          <Button icon={PlusIcon} disabled={busy} onClick={() => void snapshot()}>
            Create snapshot
          </Button>
        }
      >
        {packagesError && <RetryBanner error={packagesError} onRetry={() => void reloadPackages()} />}
        {!packages ? (
          !packagesError && <Loading />
        ) : packages.length === 0 ? (
          <Empty>No packages</Empty>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Created</th>
                  <th>Label</th>
                  <th>From</th>
                  <th>Mission</th>
                  <th className="num">Mods</th>
                  <th className="num">Size</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {packages.map(({ name, size, createdAt, manifest }) => (
                  <tr key={name}>
                    <td>{formatDateTime(createdAt)}</td>
                    <td>
                      <span className="row">
                        {manifest?.label || '–'}
                        {manifest?.automatic && (
                          <Badge tone="muted" title="Made before an import; only the newest 30 are kept">
                            Automatic
                          </Badge>
                        )}
                      </span>
                    </td>
                    <td>{manifest?.instance ?? <span className="hint">Unknown</span>}</td>
                    <td>{manifest?.mission ?? '–'}</td>
                    <td className="num">{manifest?.mods.length ?? '–'}</td>
                    <td className="num">{formatBytes(size)}</td>
                    <td className="actions">
                      <Button variant="ghost" disabled={busy} onClick={() => void stage(() => api.stagePackage(name))}>
                        Preview
                      </Button>
                      <a className="button ghost" href={api.packageUrl(name)}>
                        <DownloadIcon />
                        Download
                      </a>
                      <Button variant="ghost-danger" disabled={busy} onClick={() => void remove(name)}>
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

interface PreviewProps {
  preview: PackagePreview;
  busy: boolean;
  running: boolean;
  onDiscard: () => void;
  onApply: (selection: ApplyRequest) => void;
}

/** What applying the staged package changes, with the choice of profiles/ files. */
function Preview({ preview, busy, running, onDiscard, onApply }: PreviewProps) {
  const { manifest, mission, files, profiles, settings } = preview;
  // Added files are new configuration; changed ones may hold this instance's own data.
  const [selected, setSelected] = useState(() => new Set(profiles.added));
  const [keepWorld, setKeepWorld] = useState(true);
  const [comparing, setComparing] = useState<string>();

  const modsChange = (change: ModListChange) => change.added.length + change.removed.length > 0 || change.reordered;
  const unchanged =
    !mission &&
    !modsChange(preview.mods) &&
    !modsChange(preview.serverMods) &&
    settings.length === 0 &&
    [files.added, files.changed, files.removed, profiles.added, profiles.changed].every((list) => list.length === 0);

  return (
    <>
      <dl className="facts">
        <div>
          <dt>From</dt>
          <dd>{manifest ? `${manifest.instance}${manifest.label ? `, ${manifest.label}` : ''}` : 'Unknown'}</dd>
        </div>
        <div>
          <dt>Created</dt>
          <dd>{manifest ? formatDateTime(manifest.createdAt) : '–'}</dd>
        </div>
      </dl>
      {manifest?.gameBuild && manifest.gameBuild !== preview.installedBuild && (
        <p className="warn-text">
          Made with game build {manifest.gameBuild}, installed is {preview.installedBuild ?? 'none'}.
        </p>
      )}

      {unchanged ? (
        <Empty>No differences</Empty>
      ) : (
        <div className="diff-groups">
          {mission && (
            <Group title="Mission">
              <p className="mono">
                {mission.from} → {mission.to}
              </p>
              {mission.sameMap ? (
                <Check
                  label={
                    <>
                      Keep the current world
                      <Help>Moves the storage_* folders to the new mission folder, if it has none yet.</Help>
                    </>
                  }
                  checked={keepWorld}
                  onChange={setKeepWorld}
                />
              ) : (
                <p className="hint">Another map: the current world stays in {mission.from}.</p>
              )}
            </Group>
          )}
          <ModChanges title="Mods" change={preview.mods} />
          <ModChanges title="Server mods" change={preview.serverMods} />
          {settings.length > 0 && (
            <Group title="serverDZ.cfg" count={settings.length}>
              <SettingsTable changes={settings} />
            </Group>
          )}
          <FileChanges files={files} onCompare={setComparing} />
          {profiles.added.length + profiles.changed.length > 0 && (
            <Group
              title="profiles/"
              count={profiles.added.length + profiles.changed.length}
              help="Mods keep configuration and their own data here. Only the checked files are taken over; files of this server stay."
            >
              <ProfileChoice profiles={profiles} selected={selected} onChange={setSelected} onCompare={setComparing} />
            </Group>
          )}
        </div>
      )}

      <div className="row card-foot right">
        <Button variant="ghost" disabled={busy} onClick={onDiscard}>
          Discard
        </Button>
        <Button variant="primary" disabled={busy} onClick={() => onApply({ profiles: [...selected], keepWorld })}>
          {running ? 'Apply and restart' : 'Apply'}
        </Button>
      </div>
      {comparing && <CompareDialog path={comparing} onClose={() => setComparing(undefined)} />}
    </>
  );
}

function Group({ title, count, help, children }: { title: string; count?: number; help?: string; children: ReactNode }) {
  return (
    <section className="diff-group">
      <h3>
        {title} {count !== undefined && <span className="count">{count}</span>}
        {help && <Help>{help}</Help>}
      </h3>
      {children}
    </section>
  );
}

function ModChanges({ title, change }: { title: string; change: ModListChange }) {
  if (change.added.length + change.removed.length === 0 && !change.reordered) return null;
  return (
    <Group title={title}>
      <ul className="diff">
        {change.added.map((mod) => (
          <li key={mod.id} className="added">
            {mod.title} <span className="hint">added</span>
          </li>
        ))}
        {change.removed.map((mod) => (
          <li key={mod.id} className="removed">
            {mod.title} <span className="hint">removed</span>
          </li>
        ))}
      </ul>
      {change.reordered && <p className="hint">Load order changes</p>}
    </Group>
  );
}

const formatValue = (value: SettingChange['from']) =>
  value === null ? <span className="hint">–</span> : Array.isArray(value) ? value.join(', ') : String(value);

function SettingsTable({ changes }: { changes: SettingChange[] }) {
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th>Entry</th>
            <th>Current</th>
            <th>Package</th>
          </tr>
        </thead>
        <tbody>
          {changes.map(({ key, from, to }) => (
            <tr key={key}>
              <td className="mono">{key}</td>
              <td className="mono">{formatValue(from)}</td>
              <td className="mono">{formatValue(to)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FileChanges({ files, onCompare }: { files: PackagePreview['files']; onCompare: (path: string) => void }) {
  const kinds = [
    { kind: 'added', label: 'added', list: files.added },
    { kind: 'changed', label: 'changed', list: files.changed },
    { kind: 'removed', label: 'removed', list: files.removed },
  ] as const;
  const total = files.added.length + files.changed.length + files.removed.length;
  if (total === 0) return null;
  return (
    <Group title="Mission files" count={total}>
      <ul className="diff">
        {kinds.flatMap(({ kind, label, list }) =>
          list.map((file) => (
            <li key={file} className={kind}>
              <span className="file-path">{file}</span> <span className="hint">{label}</span>
              {kind === 'changed' && <CompareButton path={file} onCompare={onCompare} />}
            </li>
          )),
        )}
      </ul>
    </Group>
  );
}

interface ProfileChoiceProps {
  profiles: PackagePreview['profiles'];
  selected: Set<string>;
  onChange: (selected: Set<string>) => void;
  onCompare: (path: string) => void;
}

/** The profiles/ files of the package by top-level folder, each folder with a checkbox for all of its files. */
function ProfileChoice({ profiles, selected, onChange, onCompare }: ProfileChoiceProps) {
  const changed = new Set(profiles.changed);
  const folders = new Map<string, string[]>();
  for (const file of [...profiles.added, ...profiles.changed].sort()) {
    const parts = file.split('/');
    const folder = parts.length > 2 ? `${parts[1]}/` : '';
    folders.set(folder, [...(folders.get(folder) ?? []), file]);
  }
  const set = (files: string[], on: boolean) => {
    const next = new Set(selected);
    for (const file of files) {
      if (on) next.add(file);
      else next.delete(file);
    }
    onChange(next);
  };

  return (
    <div className="profile-folders">
      {[...folders].map(([folder, files]) => {
        const count = files.filter((file) => selected.has(file)).length;
        return (
          <div key={folder} className="profile-folder">
            <Check
              label={
                <>
                  <span className="mono">profiles/{folder}</span> <span className="count">{files.length}</span>
                </>
              }
              checked={count === files.length}
              indeterminate={count > 0 && count < files.length}
              onChange={(on) => set(files, on)}
            />
            <ul>
              {files.map((file) => (
                <li key={file}>
                  <Check
                    label={<span className="file-path">{file.slice(`profiles/${folder}`.length)}</span>}
                    checked={selected.has(file)}
                    onChange={(on) => set([file], on)}
                  />
                  {changed.has(file) ? <Badge tone="warn">changed</Badge> : <Badge tone="ok">added</Badge>}
                  {changed.has(file) && <CompareButton path={file} onCompare={onCompare} />}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

function CompareButton({ path, onCompare }: { path: string; onCompare: (path: string) => void }) {
  return (
    <Button variant="ghost" onClick={() => onCompare(path)}>
      Compare
    </Button>
  );
}

function CompareDialog({ path, onClose }: { path: string; onClose: () => void }) {
  const [texts, setTexts] = useState<FileComparison>();
  const { run } = useAction();

  useEffect(() => {
    void run(async () => setTexts(await api.compareStaged(path)));
  }, [path, run]);

  return (
    <Dialog title={<span className="mono">{path}</span>} wide onClose={onClose}>
      <div className="compare-labels">
        <span>Current</span>
        <span>Package</span>
      </div>
      {texts ? (
        <Lazy>
          <CompareView path={path} current={texts.current} next={texts.package} />
        </Lazy>
      ) : (
        <Loading />
      )}
      <div className="row right">
        <Button data-autofocus onClick={onClose}>
          Close
        </Button>
      </div>
    </Dialog>
  );
}
