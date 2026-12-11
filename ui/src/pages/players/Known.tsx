import { useEffect, useState } from 'react';
import type { KnownPlayer, KnownSort } from '../../../../src/shared/types';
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

/** The columns that can be sorted by, greatest first. */
const SORTABLE: { sort: KnownSort; label: string }[] = [
  { sort: 'lastSeen', label: 'Last seen' },
  { sort: 'sessions', label: 'Sessions' },
  { sort: 'playtime', label: 'Time connected' },
];

export function Known() {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<KnownSort>('lastSeen');
  const players = useLoad(() => api.knownPlayers(query, sort), { key: `${query}\n${sort}` });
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
                  {SORTABLE.map(({ sort: column, label }) => (
                    <th key={column} aria-sort={sort === column ? 'descending' : undefined}>
                      <button type="button" className="sort" onClick={() => setSort(column)}>
                        {label}
                        {sort === column && ' ▼'}
                      </button>
                    </th>
                  ))}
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
