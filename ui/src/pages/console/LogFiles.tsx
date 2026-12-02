import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { formatBytes, messageOf, plural } from '../../../../src/shared/format';
import { LOG_KINDS, type LogFile, type LogKind, type LogSearch } from '../../../../src/shared/types';
import { api } from '../../api';
import { useAction, useLoad } from '../../async';
import { Badge, Button, ButtonLink, Card, Empty, IconButton, Loading, RetryBanner } from '../../components';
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

/** The game's log files by kind on the left, the chosen one on the right. The newest server log opens first. */
export function LogFiles() {
  const { data: files, error, reload } = useLoad(api.logFiles);
  const [selected, setSelected] = useState<string>();
  const shown = selected ?? files?.find((file) => file.kind === 'rpt')?.name;
  const current = files?.find((file) => file.name === shown);

  return (
    <div className="files fill">
      <Card title="Log files" icon={LogFileIcon} actions={<IconButton icon={RefreshIcon} label="Refresh the list" onClick={() => void reload()} />}>
        {error && <RetryBanner error={error} onRetry={() => void reload()} />}
        <div className="file-list">
          {!files ? (
            !error && <Loading />
          ) : files.length === 0 ? (
            <Empty>No log files</Empty>
          ) : (
            LOG_KINDS.map((kind) => {
              const ofKind = files.filter((file) => file.kind === kind);
              return (
                ofKind.length > 0 && (
                  <section key={kind} className="log-group stack hairline">
                    <h3 className="group-label">
                      {KIND_LABELS[kind]} <span className="count">{ofKind.length}</span>
                    </h3>
                    {ofKind.map((file) => (
                      <button
                        key={file.name}
                        type="button"
                        className={`file log-file ${file.name === shown ? 'on' : ''}`}
                        aria-current={file.name === shown ? 'true' : undefined}
                        onClick={() => setSelected(file.name)}
                      >
                        <span>{file.name}</span>
                        <span className="log-file-meta">
                          <time dateTime={file.modified}>{formatWhen(file.modified)}</time>
                          <span>{formatBytes(file.size)}</span>
                          {file.current && <Badge tone="ok">current</Badge>}
                        </span>
                      </button>
                    ))}
                  </section>
                )
              );
            })
          )}
        </div>
      </Card>

      {current ? (
        <Viewer key={current.name} file={current} />
      ) : (
        <Card>
          <Empty>No file selected</Empty>
        </Card>
      )}
    </div>
  );
}

interface Loaded {
  /** Oldest first */
  lines: string[];
  /** Byte offset of the first line */
  start: number;
  size: number;
}

/** One line of the file; lines out of view skip layout and paint (CSS). */
const Line = memo(function Line({ text }: { text: string }) {
  return <div className="log-text">{text || ' '}</div>;
});

/** The end of a log file, earlier parts on request, a search and the download. */
function Viewer({ file }: { file: LogFile }) {
  const [loaded, setLoaded] = useState<Loaded>();
  const [loadError, setLoadError] = useState<string>();
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<LogSearch & { query: string }>();
  const { run, pending } = useAction();
  const view = useRef<HTMLDivElement>(null);
  /** Where the view goes after new lines: to the end, or as far from the end as it was before earlier lines came in */
  const keep = useRef<'end' | number>('end');

  const loadEnd = useCallback(async () => {
    try {
      const chunk = await api.logChunk(file.name);
      keep.current = 'end';
      setLoaded({ lines: chunk.lines, start: chunk.start, size: chunk.size });
      setLoadError(undefined);
    } catch (error) {
      setLoadError(messageOf(error));
    }
  }, [file.name]);

  useEffect(() => void loadEnd(), [loadEnd]);

  // Before paint, so the lines never show at a wrong position.
  useLayoutEffect(() => {
    const element = view.current;
    if (!element) return;
    element.scrollTop = keep.current === 'end' ? element.scrollHeight : element.scrollHeight - keep.current;
  }, [loaded]);

  const loadEarlier = (before: number) =>
    run(async () => {
      const chunk = await api.logChunk(file.name, before);
      const element = view.current;
      keep.current = element ? element.scrollHeight - element.scrollTop : 'end';
      setLoaded((previous) => previous && { ...previous, lines: [...chunk.lines, ...previous.lines], start: chunk.start });
    });

  const find = (event: FormEvent) => {
    event.preventDefault();
    const text = query.trim();
    void run(async () => setSearch({ ...(await api.searchLog(file.name, text)), query: text }));
  };

  const full = loaded !== undefined && loaded.lines.length >= MAX_LINES;

  return (
    <Card
      title={<span className="mono">{file.name}</span>}
      actions={
        <>
          <span className="hint">{formatBytes(loaded?.size ?? file.size)}</span>
          <Button variant="ghost" icon={RefreshIcon} onClick={() => void loadEnd()}>
            Refresh
          </Button>
          <ButtonLink variant="ghost" icon={DownloadIcon} href={api.logUrl(file.name)} download>
            Download
          </ButtonLink>
        </>
      }
    >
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

      {loadError ? (
        <RetryBanner error={loadError} onRetry={() => void loadEnd()} />
      ) : !loaded ? (
        <Loading />
      ) : (
        <div className="log code-box" ref={view}>
          {loaded.start > 0 &&
            (full ? (
              <p className="hint log-more">Earlier lines are in the download.</p>
            ) : (
              <Button variant="ghost" className="log-more" disabled={pending} onClick={() => void loadEarlier(loaded.start)}>
                Load earlier
              </Button>
            ))}
          {loaded.lines.map((text, index) => (
            // Counted from the end, so lines keep their key when earlier ones come in.
            <Line key={loaded.lines.length - index} text={text} />
          ))}
        </div>
      )}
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
