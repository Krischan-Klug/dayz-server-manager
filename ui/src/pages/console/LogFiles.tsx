import { memo, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { formatBytes, plural } from '../../../../src/shared/format';
import { LOG_KINDS, type LogFile, type LogKind, type LogSearch } from '../../../../src/shared/types';
import { api } from '../../api';
import { useAction, useLoad } from '../../async';
import { Button, ButtonLink, Card, Loaded, RetryBanner } from '../../components';
import { formatWhen } from '../../format';
import { DownloadIcon, LogFileIcon, RefreshIcon, SearchIcon } from '../../icons';

const KIND_LABELS: Record<LogKind, string> = {
  rpt: 'Server logs',
  adm: 'Admin logs',
  script: 'Script logs',
  crash: 'Crash logs',
  error: 'Error logs',
};

/** The viewer holds at most this many lines; earlier ones are in the download. */
const MAX_LINES = 20_000;

/**
 * One card: the kind of log in a dropdown at its top, its newest file opens; a second dropdown
 * goes back to earlier files of that kind. The server log opens first.
 */
export function LogFiles() {
  const list = useLoad(api.logFiles);
  const [kind, setKind] = useState<LogKind>('rpt');
  const [selected, setSelected] = useState<string>();
  const files = list.data ?? [];
  const kinds = LOG_KINDS.filter((candidate) => files.some((file) => file.kind === candidate));
  const shownKind = kinds.includes(kind) ? kind : kinds[0];
  const ofKind = files.filter((file) => file.kind === shownKind);
  const current = ofKind.find((file) => file.name === selected) ?? ofKind[0];

  if (!current) {
    return (
      <Card title="Log files" icon={LogFileIcon} className="fill">
        <Loaded state={list} empty="No log files">
          {() => null}
        </Loaded>
      </Card>
    );
  }
  return (
    <Viewer
      key={current.name}
      file={current}
      picker={
        <>
          <select
            aria-label="Kind of log"
            value={shownKind}
            onChange={(event) => {
              setKind(event.target.value as LogKind);
              setSelected(undefined);
            }}
          >
            {kinds.map((candidate) => (
              <option key={candidate} value={candidate}>
                {KIND_LABELS[candidate]}
              </option>
            ))}
          </select>
          <select className="mono log-picker" aria-label="File" value={current.name} onChange={(event) => setSelected(event.target.value)}>
            {ofKind.map((file) => (
              <option key={file.name} value={file.name}>
                {file.name}
                {file.current ? ' (current)' : ''}
              </option>
            ))}
          </select>
        </>
      }
      listError={list.error}
      onRefresh={() => void list.reload()}
    />
  );
}

/** One line of the file; lines out of view skip layout and paint (CSS). */
const Line = memo(function Line({ text }: { text: string }) {
  return <div className="log-text">{text || ' '}</div>;
});

interface ViewerProps {
  file: LogFile;
  /** Switches to another file */
  picker: ReactNode;
  /** Why the list of files failed to load again; the files known before stay in the picker */
  listError: string | undefined;
  /** Reloads the list of files, for files that came since */
  onRefresh: () => void;
}

/** The end of a log file, earlier parts on request, a search and the download. */
function Viewer({ file, picker, listError, onRefresh }: ViewerProps) {
  const view = useRef<HTMLDivElement>(null);
  /** Where the view goes after new lines: to the end, or as far from the end as it was before earlier lines came in */
  const keep = useRef<'end' | number>('end');
  const chunk = useLoad(async () => {
    const end = await api.logChunk(file.name);
    keep.current = 'end';
    return end;
  });
  const { data: loaded, setData: setLoaded } = chunk;
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<LogSearch & { query: string }>();
  const { run, pending } = useAction();

  // Before paint, so the lines never show at a wrong position.
  useLayoutEffect(() => {
    const element = view.current;
    if (!element) return;
    element.scrollTop = keep.current === 'end' ? element.scrollHeight : element.scrollHeight - keep.current;
  }, [loaded]);

  const loadEarlier = (before: number) =>
    run(async () => {
      const earlier = await api.logChunk(file.name, before);
      const element = view.current;
      keep.current = element ? element.scrollHeight - element.scrollTop : 'end';
      setLoaded((previous) => previous && { ...previous, lines: [...earlier.lines, ...previous.lines], start: earlier.start });
    });

  const find = (event: FormEvent) => {
    event.preventDefault();
    const text = query.trim();
    void run(async () => setSearch({ ...(await api.searchLog(file.name, text)), query: text }));
  };

  return (
    <Card
      title="Log files"
      icon={LogFileIcon}
      className="fill"
      actions={
        <>
          <Button
            variant="ghost"
            icon={RefreshIcon}
            onClick={() => {
              onRefresh();
              void chunk.reload();
            }}
          >
            Refresh
          </Button>
          <ButtonLink variant="ghost" icon={DownloadIcon} href={api.logUrl(file.name)} download>
            Download
          </ButtonLink>
        </>
      }
    >
      {listError && <RetryBanner error={listError} onRetry={onRefresh} />}
      <div className="row wrap">
        {picker}
        <span className="hint">
          <time dateTime={file.modified}>{formatWhen(file.modified)}</time> · {formatBytes(loaded?.size ?? file.size)}
        </span>
      </div>
      <form className="row" role="search" onSubmit={find}>
        <input
          type="search"
          className="grow"
          aria-label="Search this file"
          placeholder="Search this file"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            if (!event.target.value) setSearch(undefined);
          }}
        />
        <Button type="submit" icon={SearchIcon} disabled={pending || !query.trim()}>
          Search
        </Button>
      </form>
      {search && <Hits search={search} />}

      <Loaded state={chunk}>
        {({ start, lines }) => (
          <div className="log code-box" ref={view}>
            {start > 0 &&
              (lines.length >= MAX_LINES ? (
                <p className="hint log-more">Earlier lines are in the download.</p>
              ) : (
                <Button variant="ghost" className="log-more" disabled={pending} onClick={() => void loadEarlier(start)}>
                  Load earlier
                </Button>
              ))}
            {lines.map((text, index) => (
              // Counted from the end, so lines keep their key when earlier ones come in.
              <Line key={lines.length - index} text={text} />
            ))}
          </div>
        )}
      </Loaded>
    </Card>
  );
}

function Hits({ search }: { search: LogSearch & { query: string } }) {
  const { hits, truncated, query } = search;
  return (
    <div className="log-hits stack dense">
      <p className="hint">
        {hits.length === 0
          ? `No line contains “${query}”`
          : `${truncated ? 'The first ' : ''}${plural(hits.length, 'line')} with “${query}”`}
      </p>
      {hits.length > 0 && (
        <ol className="code-box bare-list">
          {hits.map((hit) => (
            <li key={hit.line}>
              <span className="log-hit-line">{hit.line}</span>
              <span>{hit.text}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
