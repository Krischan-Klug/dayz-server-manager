import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { MODULES, type ModuleId } from '../../../../src/shared/modules';
import type { ChatMessage, ChatRun } from '../../../../src/shared/types';
import { api } from '../../api';
import { useLoad } from '../../async';
import { Button, ButtonLink, Card, Empty, Loaded, ModTag, RetryBanner } from '../../components';
import { DownloadIcon, ChatIcon, RefreshIcon } from '../../icons';
import { useStatusOf } from '../../status';
import { Broadcast } from './Online';

/** The chat of the running server is loaded again this often */
const POLL_MS = 5000;
/** The list of runs is loaded again this often, for a run that began since */
const RUNS_MS = 60_000;
/** Closer to the end than this, the view follows new messages */
const BOTTOM_SLACK = 40;

/** What the active modules say of a run without chat, as one text; empty without such a module. */
const chatHints = (modules: readonly ModuleId[]) =>
  modules
    .flatMap((id) => {
      const { title, chatHint } = MODULES[id];
      return chatHint ? [`${title} ${chatHint} (Config → Mods → ${title}).`] : [];
    })
    .join(' ');

/** A run as the picker names it: its start, else its file. */
const runLabel = ({ name, started, current }: ChatRun) => `${started ? started.replace('T', ' ') : name}${current ? ' (current)' : ''}`;

/**
 * One card: a run of the game in a dropdown at its top, the current one first, its chat below,
 * and a message to everyone in game at its foot.
 */
export function Chat() {
  const runs = useLoad(api.chatRuns, { every: RUNS_MS });
  const [selected, setSelected] = useState<string>();
  const list = [...(runs.data ?? [])].sort((a, b) => Number(b.current) - Number(a.current));
  const run = list.find((candidate) => candidate.name === selected) ?? list[0];

  if (!run) {
    return (
      <Card title="Chat" icon={ChatIcon} className="fill">
        <Loaded state={runs} empty="No admin logs: the chat is read from the admin log of each run">
          {() => null}
        </Loaded>
      </Card>
    );
  }
  return (
    <Messages
      key={run.name}
      run={run}
      picker={
        <select className="chat-picker" aria-label="Run" value={run.name} onChange={(event) => setSelected(event.target.value)}>
          {list.map((candidate) => (
            <option key={candidate.name} value={candidate.name}>
              {runLabel(candidate)}
            </option>
          ))}
        </select>
      }
      listError={runs.error}
      onRefresh={() => void runs.reload()}
    />
  );
}

interface MessagesProps {
  run: ChatRun;
  /** Switches to another run */
  picker: ReactNode;
  /** Why the list of runs failed to load again; the runs known before stay in the picker */
  listError: string | undefined;
  /** Reloads the list of runs */
  onRefresh: () => void;
}

/** The chat of one run; the current one is loaded again every few seconds. */
function Messages({ run, picker, listError, onRefresh }: MessagesProps) {
  const chat = useLoad(() => api.chat(run.name), { every: run.current ? POLL_MS : undefined });
  const rcon = useStatusOf(({ status }) => !!status?.rconConnected);
  const hints = useStatusOf(({ status }) => chatHints(status?.modules ?? []));
  const view = useRef<HTMLOListElement>(null);
  /** Whether the view is at its end and follows new messages */
  const atEnd = useRef(true);

  // Before paint, so new messages never show at a wrong position.
  useLayoutEffect(() => {
    const element = view.current;
    if (element && atEnd.current) element.scrollTop = element.scrollHeight;
  }, [chat.data]);

  return (
    <Card
      title="Chat"
      icon={ChatIcon}
      className="fill"
      actions={
        <>
          <Button
            variant="ghost"
            icon={RefreshIcon}
            onClick={() => {
              onRefresh();
              void chat.reload();
            }}
          >
            Refresh
          </Button>
          <ButtonLink variant="ghost" icon={DownloadIcon} href={api.chatUrl(run.name)} download>
            Download
          </ButtonLink>
        </>
      }
    >
      {listError && <RetryBanner error={listError} onRetry={onRefresh} />}
      <div className="row wrap">{picker}</div>
      <Loaded state={chat}>
        {({ messages, truncated }) =>
          messages.length === 0 ? (
            <Empty>
              {hints ? `No chat in this run. ${hints}` : 'No chat in this run'}
            </Empty>
          ) : (
            <ol
              className="chat code-box bare-list"
              ref={view}
              onScroll={(event) => {
                const element = event.currentTarget;
                atEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < BOTTOM_SLACK;
              }}
            >
              {truncated && <li className="hint">Earlier messages are in the download.</li>}
              {messages.map((message, index) => (
                // New messages come at the end, so the ones before keep their key.
                <Message key={index} message={message} />
              ))}
            </ol>
          )
        }
      </Loaded>
      {rcon && <Broadcast />}
    </Card>
  );
}

function Message({ message: { at, channel, module, name, text } }: { message: ChatMessage }) {
  return (
    <li className="chat-line">
      <time dateTime={at} title={at.replace('T', ' ')}>
        {at.slice(-8)}
      </time>
      <span className="chat-from">
        {channel && <span className="tag">{channel}</span>}
        {module && <ModTag module={module} />}
        <strong>{name}</strong>
      </span>
      <span className="chat-text">{text}</span>
    </li>
  );
}
