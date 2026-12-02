import { useState, type FormEvent } from 'react';
import { formatBytes } from '../../../../src/shared/format';
import { api } from '../../api';
import { useLoad } from '../../async';
import { Badge, Button, ButtonLink, Card, Empty, Loading, RetryBanner } from '../../components';
import { formatCount, formatDate } from '../../format';
import { PlusIcon, SearchIcon } from '../../icons';
import { useCan } from '../../session';

/** Results per page, as the server asks Steam for them. */
const PAGE_SIZE = 20;
const MAX_PAGE = 500;

export const workshopUrl = (id: string) => `https://steamcommunity.com/sharedfiles/filedetails/?id=${id}`;

interface WorkshopProps {
  /** Workshop ids already in the mod list */
  inList: ReadonlySet<string>;
  pending: boolean;
  onAdd: (id: string) => void;
}

/** Search in the DayZ Workshop; without a Steam Web API key a toned-down card that leads to setting one. */
export function Workshop({ inList, pending, onAdd }: WorkshopProps) {
  const [input, setInput] = useState('');
  const [search, setSearch] = useState({ text: '', page: 1 });
  const key = `${search.page}:${search.text}`;
  const { data, error, reload } = useLoad(async () => ({ key, result: await api.searchWorkshop(search.text, search.page) }), undefined, key);
  const retry = error && <RetryBanner error={error} onRetry={() => void reload()} />;
  const accounts = useCan('accounts');

  if (!data) {
    return (
      <Card title="Steam Workshop" icon={SearchIcon}>
        {retry || <Loading />}
      </Card>
    );
  }

  if (!data.result.configured) {
    return (
      <Card title="Steam Workshop" icon={SearchIcon} muted>
        <div className="setup-step">
          <p className="warn-text">Searching needs a Steam Web API key.</p>
          {accounts ? (
            <ButtonLink href="#/config/accounts">Add key</ButtonLink>
          ) : (
            <p className="hint">An owner can add one under Config → Accounts.</p>
          )}
        </div>
      </Card>
    );
  }

  const { total, items } = data.result;
  const loading = data.key !== key && !error;
  const pages = Math.min(Math.ceil(total / PAGE_SIZE), MAX_PAGE);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSearch({ text: input.trim(), page: 1 });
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
      {retry}

      {items.length === 0 ? (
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
      )}

      {pages > 1 && (
        <div className="row pager">
          <Button disabled={loading || search.page <= 1} onClick={() => setSearch({ ...search, page: search.page - 1 })}>
            Previous
          </Button>
          <span className="hint">
            Page {search.page} of {formatCount(pages)}
          </span>
          <Button disabled={loading || search.page >= pages} onClick={() => setSearch({ ...search, page: search.page + 1 })}>
            Next
          </Button>
        </div>
      )}
    </Card>
  );
}
