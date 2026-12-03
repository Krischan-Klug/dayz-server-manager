import { useState, type FormEvent } from 'react';
import { MAX_MESSAGE } from '../../../../src/shared/messages';
import { BE_GUID, STEAM64 } from '../../../../src/shared/players';
import { api } from '../../api';
import { useAction } from '../../async';
import { Button, Chip, Field } from '../../components';
import { Dialog } from '../../confirm';

const DURATIONS = [
  { label: '1 hour', minutes: 60 },
  { label: '1 day', minutes: 24 * 60 },
  { label: '7 days', minutes: 7 * 24 * 60 },
  { label: '30 days', minutes: 30 * 24 * 60 },
  { label: 'Permanent', minutes: 0 },
];

interface BanDialogProps {
  /** The player to ban; without one the dialog asks for a GUID or Steam64 ID */
  player?: { name: string; guid: string };
  onClose: () => void;
  onBanned?: () => void;
}

/** The one ban dialog: a duration, a reason and, without a player, whom to ban. */
export function BanDialog({ player, onClose, onBanned }: BanDialogProps) {
  const [id, setId] = useState('');
  const [minutes, setMinutes] = useState(DURATIONS[1]!.minutes);
  const [reason, setReason] = useState('');
  const { run, pending } = useAction();
  const target = player?.guid ?? id.trim();
  const valid = STEAM64.test(target) || BE_GUID.test(target.toLowerCase());

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!valid) return;
    if (await run(() => api.ban({ player: target, minutes, reason }), `${player?.name ?? target} banned`)) {
      onClose();
      onBanned?.();
    }
  };

  return (
    <Dialog title={player ? `Ban ${player.name}` : 'Add ban'} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        {!player && (
          <Field label="Player" help="BattlEye GUID or Steam64 ID" error={id.trim() !== '' && !valid && 'Expected 32 hex digits or a 17-digit Steam64 ID'}>
            <input data-autofocus className="mono" autoComplete="off" value={id} onChange={(event) => setId(event.target.value)} />
          </Field>
        )}
        <div className="chips" role="group" aria-label="Duration">
          {DURATIONS.map((duration) => (
            <Chip key={duration.minutes} on={minutes === duration.minutes} onClick={() => setMinutes(duration.minutes)}>
              {duration.label}
            </Chip>
          ))}
        </div>
        <Field label="Reason" help="Shown to the player">
          <input data-autofocus={player ? true : undefined} autoComplete="off" maxLength={MAX_MESSAGE} value={reason} onChange={(event) => setReason(event.target.value)} />
        </Field>
        <div className="row right">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="danger" disabled={!valid || pending}>
            Ban
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
