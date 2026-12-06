import { useState } from 'react';
import { formatBytes } from '../../../../src/shared/format';
import type { FileChange, ImportRequest, ModListChange, PackagePreview, SettingChange, StagedPackage } from '../../../../src/shared/types';
import { PACKAGE_LABEL_MAX } from '../../../../src/shared/limits';
import { api } from '../../api';
import { useAction, useLoad } from '../../async';
import { Badge, Button, ButtonLink, Card, Check, CompareView, Empty, Field, FormSection, Help, Loaded, UploadButton, type Tone } from '../../components';
import { CompareDialog, FormDialog, useConfirm } from '../../dialog';
import { formatDateTime } from '../../format';
import { DownloadIcon, HistoryIcon, PlusIcon, TransferIcon } from '../../icons';
import { useConfig } from '../../session';
import { StopNotice, usePlayersOnline, useServerOperation } from '../../status';
import { groupChanges, summaryOf, type ChangeGroup } from './packageChanges';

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

  const [creating, setCreating] = useState(false);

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
                // A package staged anew, or the same one against a changed server, starts with all its files checked.
                key={JSON.stringify([preview.manifest, preview.files])}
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
          <Button variant="primary" icon={PlusIcon} disabled={busy} onClick={() => setCreating(true)}>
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
      {creating && <CreateDialog onClose={() => setCreating(false)} onCreated={() => void reloadPackages()} />}
    </div>
  );
}

/** Creates a package of the config as it is, with a name to find it by, which may stay empty. */
function CreateDialog({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [name, setName] = useState('');
  const { run, pending, error } = useAction({ inline: true });
  const label = name.trim();

  const submit = async () => {
    if (await run(() => api.createPackage(label || undefined), 'Package created')) {
      onClose();
      onCreated();
    }
  };

  return (
    <FormDialog title="Create package" action="Create package" valid={label.length <= PACKAGE_LABEL_MAX} pending={pending} error={error} onSubmit={() => void submit()} onClose={onClose}>
      <Field label="Name" help="Optional. Shown in the list and part of the file name, e.g. Before wipe.">
        <input data-autofocus maxLength={PACKAGE_LABEL_MAX} autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} />
      </Field>
    </FormDialog>
  );
}

interface PreviewProps {
  preview: PackagePreview;
  busy: boolean;
  running: boolean;
  onDiscard: () => void;
  onImport: (selection: ImportRequest) => void;
}

/** What importing the staged package changes, with the choice of files: all of them unless one is unchecked. */
function Preview({ preview, busy, running, onDiscard, onImport }: PreviewProps) {
  const { manifest, mission, files, settings } = preview;
  const [selected, setSelected] = useState(() => new Set(files.map((change) => change.path)));
  const [keepWorld, setKeepWorld] = useState(true);
  const [comparing, setComparing] = useState<string>();
  const groups = groupChanges(preview);

  const modsChange = (change: ModListChange) => change.added.length + change.removed.length > 0 || change.reordered;
  /** Changes that come with every import; only the files can be unchecked */
  const always = mission !== null || modsChange(preview.mods) || modsChange(preview.serverMods) || settings.length > 0;
  const unchanged = !always && files.length === 0;
  /** Importing would change nothing, only stop and start the server */
  const nothing = !always && selected.size === 0;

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
          {files.length > 0 && <p className="hint">Checked files are taken over. Uncheck a file to keep it as it is on this server.</p>}
          <FileChanges
            title="Mission files"
            help="The files of the mission folder: the game's own, and what mods and you added. Checked ones are added, changed or removed."
            groups={groups.mission}
            selected={selected}
            onChange={setSelected}
            onCompare={setComparing}
          />
          <FileChanges
            title="profiles/"
            help="What mods keep there, settings and their own data alike. Checked files are added or changed; nothing in profiles/ is ever removed."
            groups={groups.profiles}
            selected={selected}
            onChange={setSelected}
            onCompare={setComparing}
          />
        </div>
      )}

      <div className="row card-foot right">
        <Button variant="ghost" disabled={busy} onClick={onDiscard}>
          Discard
        </Button>
        <Button variant={running ? 'danger' : 'primary'} disabled={busy || nothing} onClick={() => onImport({ files: [...selected], keepWorld })}>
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

const TONES: Record<FileChange['kind'], Tone> = { added: 'ok', changed: 'warn', removed: 'error' };
/** A group with more files than this starts closed, so a long package still reads as a few lines. */
const OPEN_UP_TO = 5;

interface FileChangesProps {
  title: string;
  help: string;
  groups: ChangeGroup[];
  selected: Set<string>;
  onChange: (selected: Set<string>) => void;
  onCompare: (path: string) => void;
}

/**
 * The changed files of the mission folder or of profiles/, by where they come from. Each group has
 * a checkbox for all of its files and opens to them.
 */
function FileChanges({ title, help, groups, selected, onChange, onCompare }: FileChangesProps) {
  if (groups.length === 0) return null;
  const set = (paths: string[], on: boolean) => {
    const next = new Set(selected);
    for (const path of paths) {
      if (on) next.add(path);
      else next.delete(path);
    }
    onChange(next);
  };

  return (
    <FormSection title={title} count={groups.reduce((sum, group) => sum + group.files.length, 0)} help={help}>
      <div className="change-groups">
        {groups.map((group) => {
          const paths = group.files.map(({ change }) => change.path);
          const count = paths.filter((path) => selected.has(path)).length;
          return (
            <details key={group.name} open={paths.length <= OPEN_UP_TO}>
              <summary>
                <Check
                  label={<span className="sr-only">All of {group.name}</span>}
                  checked={count === paths.length}
                  indeterminate={count > 0 && count < paths.length}
                  onChange={(on) => set(paths, on)}
                />
                <span className="mono">{group.name}</span>
                <span className="count">{summaryOf(group)}</span>
              </summary>
              <ul className="bare-list">
                {group.files.map(({ change: { path, kind }, label }) => (
                  <li key={path}>
                    <Check label={<span className="file-path">{label}</span>} checked={selected.has(path)} onChange={(on) => set([path], on)} />
                    <Badge tone={TONES[kind]}>{kind}</Badge>
                    {kind === 'changed' && <CompareButton path={path} onCompare={onCompare} />}
                  </li>
                ))}
              </ul>
            </details>
          );
        })}
      </div>
    </FormSection>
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
