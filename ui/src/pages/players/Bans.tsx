import { useState } from 'react';
import type { Ban } from '../../../../src/shared/types';
import { api } from '../../api';
import { useAction, useLoad } from '../../async';
import { Button, Card, Empty, Loading, RetryBanner } from '../../components';
import { useConfirm } from '../../confirm';
import { formatTimeLeft } from '../../format';
import { BanIcon, PlusIcon } from '../../icons';
import { BanDialog } from './BanDialog';

/** BattlEye's ban list; it works while the server is stopped too. */
export function Bans() {
  const { data: bans, error, reload } = useLoad(api.bans);
  const { run, pending } = useAction();
  const confirm = useConfirm();
  const [adding, setAdding] = useState(false);

  const unban = async (ban: Ban) => {
    const confirmed = await confirm({ title: `Unban ${ban.name ?? ban.id}?`, message: ban.reason || undefined, action: 'Unban' });
    if (confirmed && (await run(() => api.unban(ban), 'Unbanned'))) await reload();
  };

  return (
    <Card
      title="Bans"
      icon={BanIcon}
      actions={
        <Button variant="primary" icon={PlusIcon} onClick={() => setAdding(true)}>
          Add ban
        </Button>
      }
    >
      {error && <RetryBanner error={error} onRetry={() => void reload()} />}
      {!bans ? (
        !error && <Loading />
      ) : bans.length === 0 ? (
        <Empty>No bans</Empty>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>GUID or IP</th>
                <th>Player</th>
                <th>Time left</th>
                <th>Reason</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {bans.map((ban) => (
                <tr key={`${ban.index}-${ban.id}`}>
                  <td className="mono">{ban.id}</td>
                  <td>{ban.name ?? '–'}</td>
                  <td>{formatTimeLeft(ban.minutesLeft)}</td>
                  <td>{ban.reason || '–'}</td>
                  <td className="actions">
                    <Button variant="ghost" disabled={pending} onClick={() => void unban(ban)}>
                      Unban
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {adding && <BanDialog onClose={() => setAdding(false)} onBanned={() => void reload()} />}
    </Card>
  );
}
