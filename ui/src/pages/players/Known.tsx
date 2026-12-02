import { useEffect, useState } from 'react';
import type { KnownPlayer } from '../../../../src/shared/types';
import { api } from '../../api';
import { useLoad } from '../../async';
import { Badge, Button, Card, Empty, Loading, RetryBanner } from '../../components';
import { formatWhen } from '../../format';
import { ContactsIcon } from '../../icons';
import { useStatusOf } from '../../status';
import { BanDialog } from './BanDialog';

/** Typing pauses this long before the search runs. */
const SEARCH_DELAY_MS = 250;

export function Known() {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const { data: players, error, reload } = useLoad(() => api.knownPlayers(query), undefined, query);
  const online = useStatusOf(({ status }) => (status?.players ?? []).map((player) => player.guid).join());
  const [banning, setBanning] = useState<KnownPlayer>();

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [search]);

  return (
    <Card title="Known players" icon={ContactsIcon}>
      <input type="search" aria-label="Search players" placeholder="Search by name or GUID" value={search} onChange={(event) => setSearch(event.target.value)} />
      {error && <RetryBanner error={error} onRetry={() => void reload()} />}
      {!players ? (
        !error && <Loading />
      ) : players.length === 0 ? (
        <Empty>{query ? 'No player found' : 'No players yet'}</Empty>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Last seen</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {players.map((player) => (
                <tr key={player.guid}>
                  <td title={[player.guid, ...player.names.slice(0, -1)].join('\n')}>{player.name}</td>
                  <td>
                    {online.includes(player.guid) ? <Badge tone="ok">Online</Badge> : formatWhen(player.lastSeen)}
                  </td>
                  <td className="actions">
                    <Button variant="ghost-danger" onClick={() => setBanning(player)}>
                      Ban
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {banning && <BanDialog player={banning} onClose={() => setBanning(undefined)} />}
    </Card>
  );
}
