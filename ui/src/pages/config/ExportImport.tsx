import { useState } from 'react';
import { formatBytes } from '../../../../src/shared/format';
import type { ImportRequest, ModListChange, PackagePreview, SettingChange, StagedPackage } from '../../../../src/shared/types';
import { api } from '../../api';
import { useLoad } from '../../async';
import { Badge, Button, ButtonLink, Card, Check, CompareView, Empty, FormSection, Help, Loaded, UploadButton } from '../../components';
import { CompareDialog, useConfirm } from '../../dialog';
import { formatDateTime } from '../../format';
import { DownloadIcon, HistoryIcon, PlusIcon, TransferIcon } from '../../icons';
import { useConfig } from '../../session';
import { StopNotice, usePlayersOnline, useServerOperation } from '../../status';

/** Starts the download of a file the manager serves, like a click on a download link. */
function download(url: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = '';
  link.click();
}

export function ExportImport() {
  const packages = useLoad(api.packages);
  const reloadPackages = packages.reload;
  const staged = useLoad(api.staged);
  const { setData: setStaged, reload: reloadStaged } = staged;
  const { reload: reloadConfig } = useConfig();
  const { run, start, locked: busy, up } = useServerOperation(() => {
    void reloadPackages();
    void reloadStaged();
    // An imported package changed the content.
    void reloadConfig();
  });
  const confirm = useConfirm();
  const online = usePlayersOnline();

  const exportNow = () =>
    run(async () => {
      const created = await api.createPackage('export');
      await reloadPackages();
      download(api.packageUrl(created.name));
    });

  const stage = (load: () => Promise<StagedPackage>) => run(async () => setStaged(await load()));

  const discard = async () => {
    if (await run(api.discardStaged)) setStaged({ preview: null });
  };

  const importStaged = async (selection: ImportRequest) => {
    const confirmed = await confirm({
      title: 'Import this package?',
      message: (
        <StopNotice online={online}>
          {up ? 'The server stops, the changes listed are made, and it starts again.' : 'The changes listed are made.'} The
          current config is kept as a package first.
        </StopNotice>
      ),
      action: up ? 'Import and restart' : 'Import',
      danger: up,
    });
    if (confirmed) void start(() => api.importStaged(selection), 'Package imported');
  };

  const remove = async (name: string) => {
    const confirmed = await confirm({ title: 'Delete this package?', message: <code>{name}</code>, action: 'Delete', danger: true });
    if (confirmed && (await run(() => api.deletePackage(name), 'Package deleted'))) await reloadPackages();
  };

  const create = async () => {
    if (await run(() => api.createPackage(), 'Package created')) await reloadPackages();
  };

  return (
    <div className="stack">
      <Card
        title="Config package"
        icon={TransferIcon}
        actions={
          <>
            <UploadButton accept=".gz,.tgz,application/gzip" disabled={busy} onFiles={([file]) => void stage(() => api.stageUpload(file!))}>
              Upload
            </UploadButton>
            <Button icon={DownloadIcon} disabled={busy} onClick={() => void exportNow()}>
              Export
            </Button>
          </>
        }
      >
        <Loaded state={staged}>
          {({ preview }) =>
            preview ? (
              <Preview
                key={JSON.stringify(preview.manifest)}
                preview={preview}
                busy={busy}
                running={up}
                onDiscard={() => void discard()}
                onImport={(selection) => void importStaged(selection)}
              />
            ) : (
              <Empty>No package staged</Empty>
            )
          }
        </Loaded>
      </Card>

      <Card
        title="Packages"
        icon={HistoryIcon}
        actions={
          <Button icon={PlusIcon} disabled={busy} onClick={() => void create()}>
            Create package
          </Button>
        }
      >
        <Loaded state={packages} empty="No packages">
          {(list) => (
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
                  {list.map(({ name, size, createdAt, manifest }) => (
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
                        <ButtonLink variant="ghost" icon={DownloadIcon} href={api.packageUrl(name)} download>
                          Download
                        </ButtonLink>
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
        </Loaded>
      </Card>
    </div>
  );
}

interface PreviewProps {
  preview: PackagePreview;
  busy: boolean;
  running: boolean;
  onDiscard: () => void;
  onImport: (selection: ImportRequest) => void;
}

/** What importing the staged package changes, with the choice of profiles/ files. */
function Preview({ preview, busy, running, onDiscard, onImport }: PreviewProps) {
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
        <div className="stack tight">
          {mission && (
            <FormSection title="Mission">
              <p className="mono">
                {mission.from} → {mission.to}
              </p>
              {mission.sameMap ? (
                <Check
                  label={
                    <>
                      Keep the current world
                      <Help topic="Keep the current world">Moves the storage_* folders to the new mission folder, if it has none yet.</Help>
                    </>
                  }
                  checked={keepWorld}
                  onChange={setKeepWorld}
                />
              ) : (
                <p className="hint">Another map: the current world stays in {mission.from}.</p>
              )}
            </FormSection>
          )}
          <ModChanges title="Mods" change={preview.mods} />
          <ModChanges title="Server mods" change={preview.serverMods} />
          {settings.length > 0 && (
            <FormSection title="serverDZ.cfg" count={settings.length}>
              <SettingsTable changes={settings} />
            </FormSection>
          )}
          <FileChanges files={files} onCompare={setComparing} />
          {profiles.added.length + profiles.changed.length > 0 && (
            <FormSection
              title="profiles/"
              count={profiles.added.length + profiles.changed.length}
              help="Mods keep configuration and their own data here. Only the checked files are taken over; files of this server stay."
            >
              <ProfileChoice profiles={profiles} selected={selected} onChange={setSelected} onCompare={setComparing} />
            </FormSection>
          )}
        </div>
      )}

      <div className="row card-foot right">
        <Button variant="ghost" disabled={busy} onClick={onDiscard}>
          Discard
        </Button>
        <Button variant={running ? 'danger' : 'primary'} disabled={busy} onClick={() => onImport({ profiles: [...selected], keepWorld })}>
          {running ? 'Import and restart' : 'Import'}
        </Button>
      </div>
      {comparing && <PackageCompare path={comparing} onClose={() => setComparing(undefined)} />}
    </>
  );
}

function ModChanges({ title, change }: { title: string; change: ModListChange }) {
  if (change.added.length + change.removed.length === 0 && !change.reordered) return null;
  return (
    <FormSection title={title}>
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
    </FormSection>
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
    <FormSection title="Mission files" count={total}>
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
    </FormSection>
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
    <div className="stack tight">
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
            <ul className="bare-list">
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

function PackageCompare({ path, onClose }: { path: string; onClose: () => void }) {
  const texts = useLoad(() => api.compareStaged(path), { key: path });
  return (
    <CompareDialog path={path} labels={['Current', 'Package']} onClose={onClose}>
      <Loaded state={texts}>{({ current, package: next }) => <CompareView path={path} current={current} next={next} />}</Loaded>
    </CompareDialog>
  );
}
