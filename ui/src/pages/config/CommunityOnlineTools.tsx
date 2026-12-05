import { useState } from 'react';
import { STEAM64 } from '../../../../src/shared/players';
import type { CotAdmin } from '../../../../src/shared/types';
import { api } from '../../api';
import { useAction, useLoad } from '../../async';
import { Badge, Button, Card, Check, Field, Help, Loaded, ModTag } from '../../components';
import { FormDialog, useConfirm } from '../../dialog';
import { PlusIcon, ShieldIcon } from '../../icons';
import { StopNotice, usePlayersOnline, useServerOperation } from '../../status';
import { ModTab } from './mods/ModTab';

/** A player as the list shows them: the name when known, else the Steam64 or player ID. */
const nameOf = (admin: CotAdmin) => admin.name ?? admin.steam64 ?? admin.id;

/** What a change does while the server runs, for the dialogs. */
const RESTART_NOTE = 'The server stops, the change is saved, and it starts again: COT reads and writes these files while it runs.';

/** The Community Online Tools module: one page, its admins. */
export function CommunityOnlineTools() {
  return <ModTab module="cot" settings={false} custom={[{ id: 'admins', title: 'Admins', component: Admins }]} />;
}

/** Who holds which of COT's roles. */
function Admins() {
  const admins = useLoad(api.cotAdmins);
  const { reload } = admins;
  const { run, follow, locked, up } = useServerOperation(() => void reload());
  const confirm = useConfirm();
  const online = usePlayersOnline();
  const [editing, setEditing] = useState<CotAdmin | 'new'>();

  const remove = async (admin: CotAdmin) => {
    const confirmed = await confirm({
      title: `Remove ${nameOf(admin)} as admin?`,
      message: <StopNotice online={up ? online : undefined}>{up ? RESTART_NOTE : 'The player keeps only the role everyone.'}</StopNotice>,
      action: up ? 'Remove and restart' : 'Remove',
      danger: true,
    });
    if (confirmed && (await run(() => api.removeCotAdmin(admin.id)))) await follow(`${nameOf(admin)} removed`);
  };

  return (
    <Card
      title={
        <>
          Admins
          <Help topic="Admins">Players with a role of Community Online Tools besides everyone. What each role may do is set in its file under profiles/PermissionsFramework/Roles/.</Help>
          <ModTag module="cot" />
        </>
      }
      icon={ShieldIcon}
      actions={
        <Button variant="primary" icon={PlusIcon} disabled={locked} onClick={() => setEditing('new')}>
          Add admin
        </Button>
      }
    >
      <Loaded state={admins}>
        {({ admins: list, roles }) => (
          <>
            {list.length === 0 ? (
              <p className="empty">Nobody has a role yet. Add a player by their Steam64 ID.</p>
            ) : (
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Player</th>
                      <th>Roles</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((admin) => (
                      <tr key={admin.id}>
                        <td>
                          <span className="row-title">
                            {nameOf(admin)}
                            {admin.name && <span className="hint mono">{admin.steam64 ?? admin.id}</span>}
                          </span>
                        </td>
                        <td>
                          <div className="row wrap">
                            {admin.roles.map((role) => (
                              <Badge key={role} tone="muted">
                                {role}
                              </Badge>
                            ))}
                          </div>
                        </td>
                        <td className="actions">
                          <Button variant="ghost" disabled={locked} onClick={() => setEditing(admin)}>
                            Change roles
                          </Button>
                          <Button variant="ghost-danger" disabled={locked} onClick={() => void remove(admin)}>
                            Remove
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {editing && (
              <AdminDialog
                admin={editing === 'new' ? undefined : editing}
                roles={roles}
                up={up}
                online={online}
                onClose={() => setEditing(undefined)}
                onSent={(success) => void follow(success)}
              />
            )}
          </>
        )}
      </Loaded>
    </Card>
  );
}

interface AdminDialogProps {
  /** Without one, a new admin */
  admin?: CotAdmin;
  /** The roles there are, without everyone */
  roles: string[];
  /** The server runs: saving restarts it */
  up: boolean;
  online: string | undefined;
  onClose: () => void;
  /** The request was accepted; `success` is the message once it is done */
  onSent: (success: string) => void;
}

/** Adds a player with roles, or changes the roles of one. */
function AdminDialog({ admin, roles, up, online, onClose, onSent }: AdminDialogProps) {
  const [steam64, setSteam64] = useState('');
  const [chosen, setChosen] = useState<string[]>(admin?.roles ?? (roles.includes('admin') ? ['admin'] : []));
  const { run, pending, error } = useAction({ inline: true });
  const id = steam64.trim();
  const same = admin !== undefined && [...chosen].sort().join() === [...admin.roles].sort().join();
  const valid = chosen.length > 0 && !same && (admin !== undefined || STEAM64.test(id));

  const submit = async () => {
    const send = admin ? () => api.setCotRoles(admin.id, chosen) : () => api.addCotAdmin({ steam64: id, roles: chosen });
    if (await run(send)) {
      onClose();
      onSent(admin ? `Roles of ${nameOf(admin)} saved` : `${id} added`);
    }
  };

  return (
    <FormDialog
      title={admin ? `Change the roles of ${nameOf(admin)}` : 'Add admin'}
      message={up ? <StopNotice online={online}>{RESTART_NOTE}</StopNotice> : undefined}
      action={`${admin ? 'Save' : 'Add admin'}${up ? ' and restart' : ''}`}
      danger={up}
      valid={valid}
      pending={pending}
      error={error}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      {!admin && (
        <Field label="Steam64 ID" help="17 digits, from the player's Steam profile." error={id !== '' && !STEAM64.test(id) && 'Not a Steam64 ID.'}>
          <input data-autofocus className="mono" inputMode="numeric" autoComplete="off" value={steam64} onChange={(event) => setSteam64(event.target.value)} />
        </Field>
      )}
      <fieldset className="plain stack">
        <legend className="field-label">Roles</legend>
        {roles.map((role) => (
          <Check
            key={role}
            label={role}
            checked={chosen.includes(role)}
            onChange={(on) => setChosen(on ? [...chosen, role] : chosen.filter((other) => other !== role))}
          />
        ))}
      </fieldset>
    </FormDialog>
  );
}
