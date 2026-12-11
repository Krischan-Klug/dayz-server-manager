import { useEffect, useState } from 'react';
import type { KnownPlayer } from '../../../../src/shared/types';
import { api } from '../../api';
import { useLoad } from '../../async';
import { Badge, Button, Card, Loaded } from '../../components';
import { formatCount, formatWhen } from '../../format';
import { formatDuration } from '../../../../src/shared/format';
import { ContactsIcon } from '../../icons';
import { useStatusOf } from '../../status';
import { BanDialog } from './BanDialog';

/** Typing pauses this long before the search runs. */
const SEARCH_DELAY_MS = 250;

export function Known() {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const players = useLoad(() => api.knownPlayers(query), { key: query });
  const online = useStatusOf(({ status }) => (status?.players ?? []).map((player) => player.guid).join());
  const [banning, setBanning] = useState<KnownPlayer>();

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [search]);

  return (
    <Card title="Known players" icon={ContactsIcon}>
      <input type="search" aria-label="Search players" placeholder="Search by name or GUID" value={search} onChange={(event) => setSearch(event.target.value)} />
      <Loaded state={players} empty={query ? 'No player found' : 'No players yet'}>
        {(list) => (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Last seen</th>
                  <th>Sessions</th>
                  <th>Time connected</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.map((player) => (
                  <tr key={player.guid}>
                    <td title={[player.guid, ...player.names.slice(0, -1)].join('\n')}>{player.name}</td>
                    <td>
                      {online.includes(player.guid) ? <Badge tone="ok">Online</Badge> : formatWhen(player.lastSeen)}
                    </td>
                    <td>{formatCount(player.sessions)}</td>
                    <td>{player.sessions ? formatDuration(player.playtimeMs) : '-'}</td>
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
      </Loaded>
      {banning && <BanDialog player={banning} onClose={() => setBanning(undefined)} />}
    </Card>
  );
}
