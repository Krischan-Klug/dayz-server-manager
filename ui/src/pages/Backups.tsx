import { api } from '../api';
import { Button, Card, Empty, formatBytes, formatDateTime, Loading } from '../components';
import { useConfirm, type ConfirmRequest } from '../confirm';
import { useAction, useLoad, useStatus } from '../hooks';
import { BackupsIcon, DownloadIcon, PlusIcon } from '../icons';

export function Backups() {
  const status = useStatus();
  const { data: backups, reload } = useLoad(api.backups);
  const { run, pending } = useAction();
  const confirm = useConfirm();
  const stopped = status?.state === 'stopped' && !status.busy;

  const act = async (action: () => Promise<unknown>, message: string, question?: ConfirmRequest) => {
    if (question && !(await confirm(question))) return;
    await run(action, message);
    await reload();
  };

  return (
    <Card
      title="Backups"
      icon={BackupsIcon}
      actions={
        <>
          <a className="button ghost" href="#/config/backups">
            Settings
          </a>
          <Button variant="primary" icon={PlusIcon} disabled={pending} onClick={() => void act(api.createBackup, 'Backup created')}>
            Create backup
          </Button>
        </>
      }
    >
      {!backups ? (
        <Loading />
      ) : backups.length === 0 ? (
        <Empty>No backups</Empty>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Created</th>
                <th className="num">Size</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {backups.map((backup) => (
                <tr key={backup.name}>
                  <td>{formatDateTime(backup.createdAt)}</td>
                  <td className="num">{formatBytes(backup.size)}</td>
                  <td className="actions">
                    <a className="button ghost" href={api.backupUrl(backup.name)}>
                      <DownloadIcon />
                      Download
                    </a>
                    <Button
                      variant="ghost"
                      disabled={pending || !stopped}
                      title={stopped ? undefined : 'The server must be stopped for this'}
                      onClick={() =>
                        void act(() => api.restoreBackup(backup.name), 'Backup restored', {
                          title: 'Restore this backup?',
                          message: `The world state is replaced with the backup from ${formatDateTime(backup.createdAt)}. The current state is lost.`,
                          action: 'Restore',
                          danger: true,
                        })
                      }
                    >
                      Restore
                    </Button>
                    <Button
                      variant="ghost-danger"
                      disabled={pending}
                      onClick={() =>
                        void act(() => api.deleteBackup(backup.name), 'Backup deleted', {
                          title: 'Delete this backup?',
                          message: `The backup from ${formatDateTime(backup.createdAt)} is deleted permanently.`,
                          action: 'Delete',
                          danger: true,
                        })
                      }
                    >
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
  );
}
