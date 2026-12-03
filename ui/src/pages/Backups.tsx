import { useRef, useState } from 'react';
import { formatBytes } from '../../../src/shared/format';
import { mapOf } from '../../../src/shared/missions';
import type { Backup, BackupPart, BackupReason, ServerConfig, WipeScope } from '../../../src/shared/types';
import { api } from '../api';
import { useAction, useLoad } from '../async';
import { Badge, Button, ButtonLink, Card, Check, isUp, Loaded, StopNotice } from '../components';
import { Dialog, useConfirm } from '../confirm';
import { formatDateTime } from '../format';
import { BackupsIcon, DownloadIcon, PlusIcon, UploadIcon, WipeIcon } from '../icons';
import { useConfig } from '../session';
import { usePlayersOnline, useServerOperation, useStatusOf } from '../status';

const REASONS: Record<BackupReason, string> = {
  restart: 'Restart',
  manual: 'Manual',
  'before-restore': 'Before restore',
  'before-wipe': 'Before wipe',
  upload: 'Upload',
};

const PARTS: Record<BackupPart, string> = {
  world: 'World and players',
  profiles: 'Mod data',
  access: 'Bans and whitelist',
};

const UNCLEAN = 'The game did not shut down cleanly before this backup; the world in it may be incomplete.';

const modIds = (mods: { id: string }[]) => mods.map((mod) => mod.id).join();

export function Backups() {
  const server = useStatusOf(({ status }) => ({
    busy: status?.busy ?? false,
    running: status ? isUp(status) : false,
    installedBuild: status?.updates.game.installed ?? null,
  }));
  const backups = useLoad(api.backups);
  const { reload } = backups;
  const { config } = useConfig();
  const { run, pending } = useAction();
  const operation = useServerOperation(() => void reload());
  const confirm = useConfirm();
  const online = usePlayersOnline();
  const fileInput = useRef<HTMLInputElement>(null);
  const [restoring, setRestoring] = useState<Backup>();
  const busy = pending || operation.running || server.busy;

  const act = async (action: () => Promise<unknown>, message: string) => {
    if (await run(action, message)) await reload();
  };

  const create = async () => {
    const confirmed =
      !server.running ||
      (await confirm({
        title: 'Create a backup?',
        message: <StopNotice online={online}>The server is stopped for the backup and started again.</StopNotice>,
        action: 'Create backup',
        danger: online !== undefined,
      }));
    if (confirmed) void operation.start(api.createBackup, 'Backup created');
  };

  const remove = async (backup: Backup) => {
    const confirmed = await confirm({
      title: 'Delete this backup?',
      message: <code>{backup.name}</code>,
      action: 'Delete',
      danger: true,
    });
    if (confirmed) await act(() => api.deleteBackup(backup.name), 'Backup deleted');
  };

  return (
    <div className="stack">
      <Card
        title="Backups"
        icon={BackupsIcon}
        actions={
          <>
            <ButtonLink variant="ghost" href="#/config/backups">
              Settings
            </ButtonLink>
            <Button icon={UploadIcon} disabled={busy} onClick={() => fileInput.current?.click()}>
              Upload
            </Button>
            <Button variant="primary" icon={PlusIcon} disabled={busy} onClick={() => void create()}>
              Create backup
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
            if (file) void act(() => api.uploadBackup(file), 'Backup uploaded');
          }}
        />
        <Loaded state={backups} empty="No backups">
          {(list) => (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Created</th>
                    <th>Reason</th>
                    <th>Mission</th>
                    <th>Game build</th>
                    <th className="num">Size</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {list.map((backup) => (
                    <tr key={backup.name}>
                      <td>{formatDateTime(backup.createdAt)}</td>
                      <td>
                        {backup.manifest ? (
                          <span className="row">
                            <Badge tone="muted">{REASONS[backup.manifest.reason]}</Badge>
                            {!backup.manifest.cleanStop && (
                              <Badge tone="warn" title={UNCLEAN}>
                                Unclean stop
                              </Badge>
                            )}
                          </span>
                        ) : (
                          <Badge tone="error" title="No valid backup.json; it can only be deleted">
                            Invalid
                          </Badge>
                        )}
                      </td>
                      <td>{backup.manifest?.mission ?? '–'}</td>
                      <td className="mono">{backup.manifest?.gameBuild ?? '–'}</td>
                      <td className="num">{formatBytes(backup.size)}</td>
                      <td className="actions">
                        {backup.manifest && (
                          <>
                            <Button variant="ghost" disabled={busy} onClick={() => setRestoring(backup)}>
                              Restore
                            </Button>
                            <ButtonLink variant="ghost" icon={DownloadIcon} href={api.backupUrl(backup.name)} download>
                              Download
                            </ButtonLink>
                          </>
                        )}
                        <Button variant="ghost-danger" disabled={busy} onClick={() => void remove(backup)}>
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
        {restoring && config && (
          <RestoreDialog
            backup={restoring}
            config={config}
            installedBuild={server.installedBuild}
            running={server.running}
            online={online}
            onClose={() => setRestoring(undefined)}
            onRestore={(parts) => {
              setRestoring(undefined);
              void operation.start(() => api.restoreBackup(restoring.name, { parts }), 'Backup restored');
            }}
          />
        )}
      </Card>
      <WipeCard
        busy={busy}
        running={server.running}
        online={online}
        onWipe={(scope) => void operation.start(() => api.wipe(scope), 'Wiped')}
      />
    </div>
  );
}

interface WipeCardProps {
  busy: boolean;
  running: boolean;
  /** `usePlayersOnline` */
  online: string | undefined;
  onWipe: (scope: WipeScope) => void;
}

const WIPES: { scope: WipeScope; label: string; deletes: string }[] = [
  { scope: 'players', label: 'Players', deletes: 'Characters and what they carry. The world stays.' },
  { scope: 'world', label: 'World', deletes: 'Loot, bases, vehicles and the mods’ world data. Characters stay.' },
  { scope: 'all', label: 'Everything', deletes: 'The whole world state, characters included.' },
];

/** Deletes world state of the current mission, after a safety backup. */
function WipeCard({ busy, running, online, onWipe }: WipeCardProps) {
  const confirm = useConfirm();

  const wipe = async ({ scope, label, deletes }: (typeof WIPES)[number]) => {
    const confirmed = await confirm({
      title: `Wipe ${label.toLowerCase()}?`,
      message: <StopNotice online={online}>{`${deletes}${running ? ' The server stops and starts again.' : ''}`}</StopNotice>,
      action: 'Wipe',
      danger: true,
    });
    if (confirmed) onWipe(scope);
  };

  return (
    <Card title="Wipe" icon={WipeIcon} className="danger-zone">
      <ul className="wipe-list bare-list">
        {WIPES.map((choice) => (
          <li key={choice.scope}>
            <div className="grow">
              <strong>{choice.label}</strong>
              <div className="hint">{choice.deletes}</div>
            </div>
            <Button variant="ghost-danger" disabled={busy} onClick={() => void wipe(choice)}>
              Wipe
            </Button>
          </li>
        ))}
      </ul>
      <p className="hint">A backup is made first.</p>
      <p className="hint">
        A wipe does not touch <code>profiles/</code>. Mods keep their own data there, for example bank balances; check per
        mod what should be cleared and do that by hand.
      </p>
    </Card>
  );
}

interface RestoreDialogProps {
  backup: Backup;
  config: ServerConfig;
  installedBuild: string | null;
  running: boolean;
  /** `usePlayersOnline` */
  online: string | undefined;
  onClose: () => void;
  onRestore: (parts: BackupPart[]) => void;
}

function RestoreDialog({ backup, config, installedBuild, running, online, onClose, onRestore }: RestoreDialogProps) {
  const manifest = backup.manifest!;
  const { content } = config;
  const otherMap = mapOf(manifest.mission) !== mapOf(content.mission);
  const [parts, setParts] = useState(manifest.parts.filter((part) => !(part === 'world' && otherMap)));
  const toggle = (part: BackupPart, on: boolean) => setParts(manifest.parts.filter((other) => (other === part ? on : parts.includes(other))));

  const differs = [
    manifest.gameBuild !== installedBuild && 'game build',
    modIds(manifest.mods) !== modIds([...content.mods, ...content.serverMods]) && 'mod list',
  ].filter(Boolean);

  return (
    <Dialog title="Restore backup" onClose={onClose}>
      <p className="dialog-message">
        {formatDateTime(backup.createdAt)}, {manifest.mission}
      </p>
      <fieldset className="checks single">
        {manifest.parts.map((part) => (
          <Check
            key={part}
            label={PARTS[part]}
            checked={parts.includes(part)}
            disabled={part === 'world' && otherMap}
            onChange={(on) => toggle(part, on)}
          />
        ))}
      </fieldset>
      {otherMap && <p className="hint">The world is from another map and cannot be restored here.</p>}
      {differs.length > 0 && <p className="warn-text">Made with a different {differs.join(' and ')}.</p>}
      {!manifest.cleanStop && <p className="warn-text">{UNCLEAN}</p>}
      <p className="hint">{running ? 'Stops the server, saves the current state as a backup, restores, starts again.' : 'Saves the current state as a backup, then restores.'}</p>
      {online && <p className="warn-text">{online}</p>}
      <div className="row right">
        <Button data-autofocus onClick={onClose}>
          Cancel
        </Button>
        <Button variant="danger" disabled={parts.length === 0} onClick={() => onRestore(parts)}>
          Restore
        </Button>
      </div>
    </Dialog>
  );
}
