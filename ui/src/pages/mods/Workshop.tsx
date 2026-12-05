import { useState, type FormEvent } from 'react';
import { formatBytes } from '../../../../src/shared/format';
import { WORKSHOP_MAX_PAGE, WORKSHOP_PAGE_SIZE } from '../../../../src/shared/limits';
import { api } from '../../api';
import { useLoad } from '../../async';
import { Badge, Button, ButtonLink, Card, Empty, Loaded } from '../../components';
import { formatCount, formatDate } from '../../format';
import { PlusIcon, SearchIcon } from '../../icons';
import { useCan } from '../../session';

export const workshopUrl = (id: string) => `https://steamcommunity.com/sharedfiles/filedetails/?id=${id}`;

interface WorkshopProps {
  /** Workshop ids already in the mod list */
  inList: ReadonlySet<string>;
  pending: boolean;
  onAdd: (id: string) => void;
}

/**
 * Search in the DayZ Workshop, which asks Steam only once the user searches; without a Steam Web
 * API key the first answer turns it into a toned-down card that leads to setting one.
 */
export function Workshop({ inList, pending, onAdd }: WorkshopProps) {
  const [input, setInput] = useState('');
  /** Nothing until the first search */
  const [search, setSearch] = useState<{ text: string; page: number }>();
  const results = useLoad(async () => search && api.searchWorkshop(search.text, search.page), { key: search && `${search.page}:${search.text}` });
  const { data, loading, reload } = results;
  const accounts = useCan('accounts');

  if (data?.configured === false) {
    return (
      <Card title="Steam Workshop" icon={SearchIcon} muted>
        <div className="setup-step">
          <p className="warn-text">Searching needs a Steam Web API key.</p>
          {accounts ? (
            <ButtonLink href="#/config/access">Add key</ButtonLink>
          ) : (
            <p className="hint">An owner can add one under Config → Access & permissions.</p>
          )}
        </div>
      </Card>
    );
  }

  const pages = data ? Math.min(Math.ceil(data.total / WORKSHOP_PAGE_SIZE), WORKSHOP_MAX_PAGE) : 0;
  const page = (to: number) => search && setSearch({ ...search, page: to });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const text = input.trim();
    // The same search again asks Steam again; a new one loads through its key.
    if (search?.text === text && search.page === 1) void reload();
    else setSearch({ text, page: 1 });
  };

  return (
    <Card title="Steam Workshop" icon={SearchIcon}>
      <form className="row" onSubmit={submit}>
        <input
          className="grow"
          type="search"
          aria-label="Search the Workshop"
          placeholder="Search DayZ mods"
          value={input}
          onChange={(event) => setInput(event.target.value)}
        />
        <Button type="submit" disabled={loading}>
          Search
        </Button>
      </form>
      {!search ? (
        <p className="hint">Search by name, or leave the field empty for the most subscribed mods.</p>
      ) : (
        <Loaded state={results}>
          {({ items }) =>
            items.length === 0 ? (
              <Empty>No results</Empty>
            ) : (
              <ul className={`workshop-grid bare-list ${loading ? 'loading' : ''}`} aria-busy={loading}>
                {items.map((item) => (
                  <li key={item.id} className="workshop-item">
                    {item.previewUrl ? (
                      <img src={item.previewUrl} alt="" loading="lazy" referrerPolicy="no-referrer" />
                    ) : (
                      <div className="preview-missing" />
                    )}
                    <div className="workshop-body">
                      <a className="workshop-title" href={workshopUrl(item.id)} target="_blank" rel="noreferrer">
                        {item.title}
                      </a>
                      <div className="hint">
                        {formatBytes(item.fileSize)} · {formatDate(item.updatedAt)}
                      </div>
                      <div className="hint">{formatCount(item.subscriptions)} subscriptions</div>
                    </div>
                    <div className="workshop-action">
                      {inList.has(item.id) ? (
                        <Badge tone="ok">In the list</Badge>
                      ) : (
                        <Button icon={PlusIcon} disabled={pending} onClick={() => onAdd(item.id)}>
                          Add
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )
          }
        </Loaded>
      )}

      {search && pages > 1 && (
        <div className="row pager">
          <Button disabled={loading || search.page <= 1} onClick={() => page(search.page - 1)}>
            Previous
          </Button>
          <span className="hint">
            Page {search.page} of {formatCount(pages)}
          </span>
          <Button disabled={loading || search.page >= pages} onClick={() => page(search.page + 1)}>
            Next
          </Button>
        </div>
      )}
    </Card>
  );
}
