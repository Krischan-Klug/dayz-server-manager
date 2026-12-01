import { memo, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { LogSource } from '../../../../src/shared/types';
import { api } from '../../api';
import { Badge, Button, Card } from '../../components';
import { useAction, useCan, useLogs, useStatusOf, type LogLine } from '../../hooks';
import { ArrowDownIcon } from '../../icons';

const SOURCES: { id: LogSource; label: string }[] = [
  { id: 'manager', label: 'Manager' },
  { id: 'steam', label: 'Steam' },
  { id: 'server', label: 'Server' },
];

/** Distance from the bottom that still counts as being at the newest line. */
const BOTTOM_SLACK = 24;

export function Live() {
  const { lines, connection } = useLogs();
  const rcon = useCan('server');
  const [hidden, setHidden] = useState<ReadonlySet<LogSource>>(new Set());
  const [follow, setFollow] = useState(true);
  const visible = useMemo(() => lines.filter((line) => !hidden.has(line.source)), [lines, hidden]);

  const toggle = (source: LogSource) =>
    setHidden((current) => {
      const next = new Set(current);
      if (!next.delete(source)) next.add(source);
      return next;
    });

  return (
    <Card
      title="Live log"
      actions={
        <>
          {connection === 'reconnecting' && <Badge tone="warn">Disconnected – reconnecting …</Badge>}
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
      <LogView lines={visible} follow={follow} onFollow={setFollow} />
      {rcon && <RconForm />}
    </Card>
  );
}

/** One line; rendered once, since entries never change. */
const LogRow = memo(function LogRow({ line }: { line: LogLine }) {
  return (
    <div className={`log-line source-${line.source}`}>
      <time>{line.clock}</time>
      <span className="log-source">{line.source}</span>
      <span>{line.text}</span>
    </div>
  );
});

interface LogViewProps {
  lines: LogLine[];
  follow: boolean;
  onFollow: (follow: boolean) => void;
}

/** The lines, kept at the newest while following. Lines out of view skip layout and paint (CSS). */
const LogView = memo(function LogView({ lines, follow, onFollow }: LogViewProps) {
  const view = useRef<HTMLDivElement>(null);
  const lastTop = useRef(0);
  const newest = lines.at(-1)?.id;

  // Before paint, so following never shows a frame at the old position.
  useLayoutEffect(() => {
    const element = view.current;
    if (follow && element) element.scrollTop = element.scrollHeight;
  }, [follow, newest, lines.length]);

  const onScroll = () => {
    const element = view.current!;
    const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight < BOTTOM_SLACK;
    // Only a move up by the user stops following; reaching the bottom again resumes it.
    if (element.scrollTop < lastTop.current && !atBottom) onFollow(false);
    else if (atBottom) onFollow(true);
    lastTop.current = element.scrollTop;
  };

  return (
    <div className="log-frame">
      <div
        className="log"
        ref={view}
        onScroll={onScroll}
        // The wheel stops following at once, before a burst of new lines can pull the view back down.
        onWheel={(event) => event.deltaY < 0 && event.currentTarget.scrollTop > 0 && onFollow(false)}
      >
        {lines.map((line) => (
          <LogRow key={line.id} line={line} />
        ))}
      </div>
      {!follow && (
        <Button className="jump" icon={ArrowDownIcon} onClick={() => onFollow(true)}>
          Jump to latest
        </Button>
      )}
    </div>
  );
});

/** Typing here re-renders only this form. */
function RconForm() {
  const connected = useStatusOf(({ status }) => status?.rconConnected ?? false);
  const [command, setCommand] = useState('');
  const [response, setResponse] = useState<string>();
  const { run, pending } = useAction();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const sent = await run(async () => setResponse((await api.rcon(command)).response || '(no output)'));
    if (sent) setCommand('');
  };

  return (
    <>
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
    </>
  );
}
