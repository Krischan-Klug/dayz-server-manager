import { useState, type FormEvent } from 'react';
import { api } from '../../api';
import { Button, Card, Empty } from '../../components';
import { useAction, useStatusOf } from '../../hooks';
import { UsersIcon } from '../../icons';

/** Who is online and a message to everyone; everything else is on the Players page. */
export function PlayersCard() {
  const { names, rcon } = useStatusOf(({ status }) => ({ names: (status?.players ?? []).map((player) => player.name), rcon: status?.rconConnected ?? false }));
  return (
    <Card
      title="Players"
      icon={UsersIcon}
      actions={
        <>
          {names.length > 0 && <span className="hint">{names.length} online</span>}
          <a className="button ghost" href="#/players/online">
            Players
          </a>
        </>
      }
    >
      {names.length === 0 ? <Empty>Nobody online</Empty> : <p>{names.join(', ')}</p>}
      <Broadcast disabled={!rcon} />
    </Card>
  );
}

function Broadcast({ disabled }: { disabled: boolean }) {
  const [message, setMessage] = useState('');
  const { run, pending } = useAction();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await run(() => api.broadcast(message), 'Message sent')) setMessage('');
  };

  return (
    <form className="row card-foot" onSubmit={submit}>
      <input
        className="grow"
        aria-label="Message to everyone in game"
        placeholder={disabled ? 'RCon not connected' : 'Message to everyone in game'}
        maxLength={200}
        value={message}
        disabled={disabled}
        onChange={(event) => setMessage(event.target.value)}
      />
      <Button type="submit" disabled={disabled || pending || !message.trim()}>
        Send
      </Button>
    </form>
  );
}
