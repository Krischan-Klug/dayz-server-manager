import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type { LogSource } from '../../../src/shared/types';
import { api } from '../api';
import { Button, Card } from '../components';
import { useAction, useLogs, useStatus } from '../hooks';
import { ArrowDownIcon } from '../icons';

const SOURCES: { id: LogSource; label: string }[] = [
  { id: 'manager', label: 'Manager' },
  { id: 'steam', label: 'Steam' },
  { id: 'server', label: 'Server' },
];

/** Distance from the bottom that still counts as being at the newest line. */
const BOTTOM_SLACK = 24;

export function Console() {
  const status = useStatus();
  const entries = useLogs();
  const [hidden, setHidden] = useState<ReadonlySet<LogSource>>(new Set());
  const [follow, setFollow] = useState(true);
  const [command, setCommand] = useState('');
  const [response, setResponse] = useState<string>();
  const { run, pending } = useAction();
  const view = useRef<HTMLDivElement>(null);
  const lastTop = useRef(0);

  const visible = entries.filter((entry) => !hidden.has(entry.source));
  const newest = visible.at(-1)?.id;

  // Before paint, so following never shows a frame at the old position.
  useLayoutEffect(() => {
    const element = view.current;
    if (follow && element) element.scrollTop = element.scrollHeight;
  }, [follow, newest, visible.length]);

  const onScroll = () => {
    const element = view.current!;
    const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight < BOTTOM_SLACK;
    // Only a move up by the user stops following; reaching the bottom again resumes it.
    if (element.scrollTop < lastTop.current && !atBottom) setFollow(false);
    else if (atBottom) setFollow(true);
    lastTop.current = element.scrollTop;
  };

  const toggle = (source: LogSource) =>
    setHidden((current) => {
      const next = new Set(current);
      if (!next.delete(source)) next.add(source);
      return next;
    });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const sent = await run(async () => setResponse((await api.rcon(command)).response || '(no output)'));
    if (sent) setCommand('');
  };

  const connected = status?.rconConnected ?? false;

  return (
    <Card
      title="Live log"
      actions={
        <>
          {SOURCES.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className={`chip source-${id} ${hidden.has(id) ? '' : 'on'}`}
              aria-pressed={!hidden.has(id)}
              onClick={() => toggle(id)}
            >
              <span className="dot" />
              {label}
            </button>
          ))}
          <label className="check follow">
            <input type="checkbox" checked={follow} onChange={(event) => setFollow(event.target.checked)} />
            Follow
          </label>
        </>
      }
    >
      <div className="log-frame">
        <div
          className="log"
          ref={view}
          onScroll={onScroll}
          // The wheel stops following at once, before a burst of new lines can pull the view back down.
          onWheel={(event) => event.deltaY < 0 && event.currentTarget.scrollTop > 0 && setFollow(false)}
        >
          {visible.map((entry) => (
            <div key={entry.id} className={`log-line source-${entry.source}`}>
              <time>{new Date(entry.time).toLocaleTimeString()}</time>
              <span className="log-source">{entry.source}</span>
              <span>{entry.text}</span>
            </div>
          ))}
        </div>
        {!follow && (
          <Button className="jump" icon={ArrowDownIcon} onClick={() => setFollow(true)}>
            Jump to latest
          </Button>
        )}
      </div>

      <form className="row card-foot" onSubmit={submit}>
        <input
          className="grow mono"
          aria-label="RCon command"
          placeholder={connected ? 'RCon command, e.g. players' : 'RCon not connected'}
          value={command}
          disabled={!connected}
          onChange={(event) => setCommand(event.target.value)}
        />
        <Button type="submit" disabled={!connected || pending || !command.trim()}>
          Run
        </Button>
      </form>
      {response && <pre className="output">{response}</pre>}
    </Card>
  );
}
