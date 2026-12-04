import { useState, type FormEvent } from 'react';
import { STEAM64 } from '../../../../src/shared/players';
import { api } from '../../api';
import { useAction, useLoad } from '../../async';
import { Button, Card, Field, IconButton, Loaded } from '../../components';
import { useConfirm } from '../../dialog';
import { PlusIcon, QueueIcon, TrashIcon } from '../../icons';

/** priority.txt: players who skip the login queue. */
export function Priority() {
  const loaded = useLoad(api.priority);
  const { data: ids, setData } = loaded;
  const { run, pending } = useAction();
  const confirm = useConfirm();
  const [id, setId] = useState('');
  const value = id.trim();
  const valid = STEAM64.test(value) && !ids?.includes(value);

  const save = (next: string[], message: string) => run(async () => setData(await api.savePriority(next)), message);

  const remove = async (id: string) => {
    if (ids && (await confirm({ title: `Remove ${id} from the priority queue?`, action: 'Remove' }))) {
      await save(ids.filter((kept) => kept !== id), 'Removed');
    }
  };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (ids && valid && (await save([...ids, value], 'Added'))) setId('');
  };

  return (
    <Card title="Priority queue" icon={QueueIcon}>
      <Loaded state={loaded} empty="Nobody in the priority queue">
        {(list) => (
          <ul className="value-list stack tight bare-list">
            {list.map((other) => (
              <li key={other}>
                <span className="mono">{other}</span>
                <IconButton icon={TrashIcon} label={`Remove ${other}`} disabled={pending} onClick={() => void remove(other)} />
              </li>
            ))}
          </ul>
        )}
      </Loaded>
      {ids && (
        <form className="row add-value card-foot" onSubmit={add}>
          <Field label="Steam64 ID" error={value !== '' && !valid && (ids.includes(value) ? 'Already in the list' : 'Not a Steam64 ID')} width="s">
            <input className="mono" autoComplete="off" value={id} onChange={(event) => setId(event.target.value)} />
          </Field>
          <Button type="submit" icon={PlusIcon} disabled={!valid || pending}>
            Add
          </Button>
        </form>
      )}
    </Card>
  );
}
