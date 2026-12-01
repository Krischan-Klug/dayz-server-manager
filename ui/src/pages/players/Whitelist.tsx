import { useState, type FormEvent } from 'react';
import { PLAYER_ID, STEAM64 } from '../../../../src/shared/players';
import type { WhitelistEntry, WhitelistInput } from '../../../../src/shared/types';
import { api } from '../../api';
import { Button, Card, Empty, Field, Fields, IconButton, Loading, RetryBanner, Toggle } from '../../components';
import { useConfirm } from '../../confirm';
import { useAction, useConfig, useLoad } from '../../hooks';
import { PlusIcon, ShieldIcon, TrashIcon } from '../../icons';

/** What to send back for an entry: its Steam64 ID where known, so it stays in the comment. */
const inputOf = ({ id, note, steam64 }: WhitelistEntry): WhitelistInput => ({ id: steam64 ?? id, note });

/** whitelist.txt, and the serverDZ.cfg entry that turns it on. It works while the server is stopped too. */
export function Whitelist() {
  const { data: entries, error, reload, setData } = useLoad(api.whitelist);
  const { config, saveContent } = useConfig();
  const { run, pending } = useAction();
  const confirm = useConfirm();

  const save = (next: WhitelistInput[], message: string) => run(async () => setData(await api.saveWhitelist(next)), message);

  const remove = async (entry: WhitelistEntry) => {
    const confirmed = await confirm({ title: `Remove ${entry.note || entry.steam64 || entry.id} from the whitelist?`, action: 'Remove', danger: true });
    if (confirmed) await save(entries!.filter((other) => other !== entry).map(inputOf), 'Removed');
  };

  const content = config?.content;
  const enabled = Number(content?.settings.enableWhitelist ?? 0) === 1;
  const setEnabled = (on: boolean) =>
    content && void run(() => saveContent({ ...content, settings: { ...content.settings, enableWhitelist: on ? 1 : 0 } }), 'Saved');

  return (
    <Card title="Whitelist" icon={ShieldIcon}>
      {content && (
        <fieldset className="plain" disabled={pending}>
          <Toggle label="Only whitelisted players can join" checked={enabled} onChange={setEnabled} />
        </fieldset>
      )}
      {error && <RetryBanner error={error} onRetry={() => void reload()} />}
      {!entries ? (
        !error && <Loading />
      ) : entries.length === 0 ? (
        <Empty>Nobody on the whitelist</Empty>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Player</th>
                <th>Note</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.id}>
                  <td className="mono" title={entry.id}>
                    {entry.steam64 ?? entry.id}
                  </td>
                  <td>{entry.note || '–'}</td>
                  <td className="actions">
                    <IconButton icon={TrashIcon} label="Remove" disabled={pending} onClick={() => void remove(entry)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {entries && <AddEntry pending={pending} onAdd={(entry) => save([...entries.map(inputOf), entry], 'Added')} />}
    </Card>
  );
}

function AddEntry({ pending, onAdd }: { pending: boolean; onAdd: (entry: WhitelistInput) => Promise<boolean> }) {
  const [id, setId] = useState('');
  const [note, setNote] = useState('');
  const value = id.trim();
  const valid = STEAM64.test(value) || PLAYER_ID.test(value);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!valid || !(await onAdd({ id: value, note }))) return;
    setId('');
    setNote('');
  };

  return (
    <form className="row wrap add-value card-foot" onSubmit={submit}>
      <Fields>
        <Field label="Steam64 or player ID" help="The 44-character player ID is in the admin log (.ADM)." error={value !== '' && !valid && 'Not a Steam64 ID or player ID'} width="m">
          <input className="mono" autoComplete="off" value={id} onChange={(event) => setId(event.target.value)} />
        </Field>
        <Field label="Note" width="s">
          <input autoComplete="off" maxLength={200} value={note} onChange={(event) => setNote(event.target.value)} />
        </Field>
      </Fields>
      <Button type="submit" icon={PlusIcon} disabled={!valid || pending}>
        Add
      </Button>
    </form>
  );
}
