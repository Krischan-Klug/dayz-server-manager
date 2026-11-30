import { useState, type FormEvent } from 'react';
import type { Status } from '../../../../src/shared/types';
import { api } from '../../api';
import { Button, Card, Empty } from '../../components';
import { useAction } from '../../hooks';
import { UsersIcon } from '../../icons';

export function PlayersCard({ status }: { status: Status }) {
  return (
    <Card title="Players" icon={UsersIcon} actions={status.players.length > 0 && <span className="hint">{status.players.length} online</span>}>
      <PlayerTable status={status} />
      <Broadcast disabled={!status.rconConnected} />
    </Card>
  );
}

function PlayerTable({ status }: { status: Status }) {
  const { run, pending } = useAction();
  if (status.players.length === 0) return <Empty>Nobody online</Empty>;

  const kick = (id: number, name: string) => {
    const reason = window.prompt(`Reason for kicking ${name}:`, '');
    if (reason !== null) void run(() => api.kick(id, reason), `${name} kicked`);
  };

  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th className="num">Ping</th>
            <th>IP</th>
            <th>GUID</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {status.players.map((player) => (
            <tr key={player.id}>
              <td>
                {player.name} {player.lobby && <span className="tag">Lobby</span>}
              </td>
              <td className="num">{player.ping} ms</td>
              <td className="mono">{player.ip}</td>
              <td className="mono">{player.guid}</td>
              <td className="actions">
                <Button variant="ghost" disabled={pending} onClick={() => kick(player.id, player.name)}>
                  Kick
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Broadcast({ disabled }: { disabled: boolean }) {
  const [message, setMessage] = useState('');
  const { run, pending } = useAction();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await run(() => api.say(message), 'Message sent')) setMessage('');
  };

  return (
    <form className="row card-foot" onSubmit={submit}>
      <input
        className="grow"
        aria-label="Message to everyone in game"
        placeholder={disabled ? 'RCon not connected' : 'Message to everyone in game'}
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
