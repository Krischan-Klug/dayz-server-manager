import { useState, type FormEvent } from 'react';
import { MAX_MESSAGE } from '../../../../src/shared/messages';
import type { Player } from '../../../../src/shared/types';
import { api } from '../../api';
import { useAction } from '../../async';
import { Button, Card, Empty, Loading } from '../../components';
import { usePrompt } from '../../dialog';
import { formatWhen } from '../../format';
import { OnlineIcon } from '../../icons';
import { useRefreshStatus, useStatusOf } from '../../status';
import { BanDialog } from './BanDialog';

export function Online() {
  const server = useStatusOf(({ status }) => status && { players: status.players, rcon: status.rconConnected, stopped: status.state === 'stopped' });
  const { run, pending } = useAction();
  const prompt = usePrompt();
  const refresh = useRefreshStatus();
  const [banning, setBanning] = useState<Player>();

  // The GUID goes along: the server acts only if the slot still holds this player.
  const message = async ({ slot, guid, name }: Player) => {
    const text = await prompt({ title: `Message to ${name}`, label: 'Message', action: 'Send', required: true, maxLength: MAX_MESSAGE });
    if (text !== null) await run(() => api.tell(slot, { guid, message: text }), 'Message sent');
  };

  const kick = async ({ slot, guid, name }: Player) => {
    const reason = await prompt({ title: `Kick ${name}?`, label: 'Reason', placeholder: 'Shown to the player', maxLength: MAX_MESSAGE, action: 'Kick', danger: true });
    if (reason !== null && (await run(() => api.kick(slot, { guid, reason }), `${name} kicked`))) await refresh();
  };

  const players = server?.players ?? [];
  return (
    <Card title="Online" icon={OnlineIcon} actions={players.length > 0 && <span className="hint">{players.length} online</span>}>
      {!server ? (
        <Loading />
      ) : !server.rcon ? (
        <Empty>{server.stopped ? 'Server is not running' : 'Waiting for the server'}</Empty>
      ) : players.length === 0 ? (
        <Empty>Nobody online</Empty>
      ) : (
        <>
          <Broadcast />
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th className="num">Ping</th>
                  <th>Online since</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {players.map((player) => (
                  <tr key={`${player.slot}-${player.guid}`}>
                    <td title={player.guid}>
                      {player.name} {player.lobby && <span className="tag">Lobby</span>}
                    </td>
                    <td className="num">{player.ping} ms</td>
                    <td>{formatWhen(player.since)}</td>
                    <td className="actions">
                      <Button variant="ghost" disabled={pending} onClick={() => void message(player)}>
                        Message
                      </Button>
                      <Button variant="ghost-danger" disabled={pending} onClick={() => void kick(player)}>
                        Kick
                      </Button>
                      <Button variant="ghost-danger" disabled={pending} onClick={() => setBanning(player)}>
                        Ban
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {banning && <BanDialog player={banning} onClose={() => setBanning(undefined)} onBanned={() => void refresh()} />}
    </Card>
  );
}

/** A message to everyone in game. */
export function Broadcast() {
  const [message, setMessage] = useState('');
  const { run, pending } = useAction();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await run(() => api.broadcast(message), 'Message sent')) setMessage('');
  };

  return (
    <form className="row" onSubmit={submit}>
      <input
        className="grow"
        aria-label="Message to everyone in game"
        placeholder="Message to everyone in game"
        maxLength={MAX_MESSAGE}
        value={message}
        onChange={(event) => setMessage(event.target.value)}
      />
      <Button type="submit" disabled={pending || !message.trim()}>
        Send
      </Button>
    </form>
  );
}
