import { useState, type FormEvent } from 'react';
import type { Player } from '../../../../src/shared/types';
import { api } from '../../api';
import { Button, Card, Empty } from '../../components';
import { usePrompt } from '../../confirm';
import { useAction, useRefreshStatus, useStatusOf } from '../../hooks';
import { UsersIcon } from '../../icons';

export function PlayersCard() {
  const { players, rcon } = useStatusOf(({ status }) => ({ players: status?.players ?? [], rcon: status?.rconConnected ?? false }));
  return (
    <Card title="Players" icon={UsersIcon} actions={players.length > 0 && <span className="hint">{players.length} online</span>}>
      <PlayerTable players={players} />
      <Broadcast disabled={!rcon} />
    </Card>
  );
}

function PlayerTable({ players }: { players: Player[] }) {
  const { run, pending } = useAction();
  const prompt = usePrompt();
  const refresh = useRefreshStatus();
  if (players.length === 0) return <Empty>Nobody online</Empty>;

  // The GUID goes along: the server kicks only if the slot still holds this player.
  const kick = async ({ id, guid, name }: Player) => {
    const reason = await prompt({ title: `Kick ${name}?`, label: 'Reason', placeholder: 'Shown to the player', action: 'Kick', danger: true });
    if (reason === null) return;
    await run(() => api.kick(id, { guid, reason }), `${name} kicked`);
    await refresh();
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
          {players.map((player) => (
            <tr key={`${player.id}-${player.guid}`}>
              <td>
                {player.name} {player.lobby && <span className="tag">Lobby</span>}
              </td>
              <td className="num">{player.ping} ms</td>
              <td className="mono">{player.ip}</td>
              <td className="mono">{player.guid}</td>
              <td className="actions">
                <Button variant="ghost-danger" disabled={pending} onClick={() => void kick(player)}>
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
