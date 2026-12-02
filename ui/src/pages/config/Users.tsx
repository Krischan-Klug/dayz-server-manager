import { useState, type FormEvent } from 'react';
import { MIN_PASSWORD_LENGTH, PERMISSIONS, permissionsAdded, ROLE_LABELS, ROLES, USER_NAME, USER_NAME_RULE, type Role } from '../../../../src/shared/roles';
import type { User } from '../../../../src/shared/types';
import { api } from '../../api';
import { useAction, useLoad } from '../../async';
import { Badge, Button, Card, Field, Help, Loaded, RoleBadge } from '../../components';
import { Dialog, useConfirm } from '../../confirm';
import { formatDateTime } from '../../format';
import { PlusIcon, UserListIcon } from '../../icons';
import { useUser } from '../../session';

/** 16 random characters, URL-safe. */
function randomPassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_');
}

/** "a moderator", "an admin" */
const withArticle = (role: Role) => {
  const label = ROLE_LABELS[role].toLowerCase();
  return `${/^[aeiou]/.test(label) ? 'an' : 'a'} ${label}`;
};

/** What each role may do, each beyond the role before it. */
function RolesHelp() {
  return (
    <ul className="hints">
      {ROLES.map((role, index) => (
        <li key={role}>
          <strong>{ROLE_LABELS[role]}</strong>: {index > 0 && `everything ${withArticle(ROLES[index - 1]!)} may, plus `}
          {permissionsAdded(role)
            .map((permission) => PERMISSIONS[permission].label)
            .join('; ')}
        </li>
      ))}
    </ul>
  );
}

/** The users of the manager, for owners. The built-in owner and the own row have no actions. */
export function Users() {
  const users = useLoad(api.users);
  const { setData } = users;
  const me = useUser();
  const [adding, setAdding] = useState(false);
  const [resetting, setResetting] = useState<User>();
  const [changingRole, setChangingRole] = useState<User>();
  const { run, pending } = useAction();
  const confirm = useConfirm();

  const remove = async (user: User) => {
    const confirmed = await confirm({ title: `Delete ${user.name}?`, message: 'The user is signed out at once.', action: 'Delete', danger: true });
    if (confirmed) await run(async () => setData(await api.deleteUser(user.name)), `${user.name} deleted`);
  };

  return (
    <Card
      title={
        <>
          Users
          <Help topic="Roles">
            <RolesHelp />
          </Help>
        </>
      }
      icon={UserListIcon}
      actions={
        <Button variant="primary" icon={PlusIcon} onClick={() => setAdding(true)}>
          Add user
        </Button>
      }
    >
      <Loaded state={users}>
        {(list) => (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Role</th>
                  <th>Created</th>
                  <th>Last login</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.map((user) => {
                  const editable = !user.builtIn && user.name !== me.name;
                  return (
                    <tr key={user.name}>
                      <td>{user.name}</td>
                      <td>
                        <RoleBadge role={user.role} />
                      </td>
                      <td>{user.createdAt ? formatDateTime(user.createdAt) : '–'}</td>
                      <td>{user.lastLogin ? formatDateTime(user.lastLogin) : <span className="hint">Never</span>}</td>
                      <td className="actions">
                        {user.builtIn ? (
                          <Badge tone="muted">Set by UI_PASSWORD</Badge>
                        ) : (
                          editable && (
                            <>
                              <Button variant="ghost" disabled={pending} onClick={() => setChangingRole(user)}>
                                Change role
                              </Button>
                              <Button variant="ghost" disabled={pending} onClick={() => setResetting(user)}>
                                Reset password
                              </Button>
                              <Button variant="ghost-danger" disabled={pending} onClick={() => void remove(user)}>
                                Delete
                              </Button>
                            </>
                          )
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Loaded>
      {adding && <AddUser onClose={() => setAdding(false)} onSaved={setData} />}
      {resetting && <ResetPassword user={resetting} onClose={() => setResetting(undefined)} onSaved={setData} />}
      {changingRole && <ChangeRole user={changingRole} onClose={() => setChangingRole(undefined)} onSaved={setData} />}
    </Card>
  );
}

interface PasswordFieldProps {
  value: string;
  onChange: (value: string) => void;
}

/** A new password; "Generate" fills in a random one and shows it, to pass on before saving. */
function NewPasswordField({ value, onChange }: PasswordFieldProps) {
  const [shown, setShown] = useState(false);
  return (
    <div className="row add-value">
      <Field label="Password" help={`At least ${MIN_PASSWORD_LENGTH} characters.`}>
        <input
          type={shown ? 'text' : 'password'}
          className={shown ? 'mono' : undefined}
          autoComplete="new-password"
          value={value}
          onChange={(event) => {
            setShown(false);
            onChange(event.target.value);
          }}
        />
      </Field>
      <Button
        onClick={() => {
          setShown(true);
          onChange(randomPassword());
        }}
      >
        Generate
      </Button>
    </div>
  );
}

interface DialogProps {
  onClose: () => void;
  onSaved: (users: User[]) => void;
}

function AddUser({ onClose, onSaved }: DialogProps) {
  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>('moderator');
  const [password, setPassword] = useState('');
  const { run, pending } = useAction();
  const key = name.trim().toLowerCase();
  const valid = USER_NAME.test(key) && password.length >= MIN_PASSWORD_LENGTH;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (valid && (await run(async () => onSaved(await api.createUser({ name: key, role, password })), `${key} added`))) onClose();
  };

  return (
    <Dialog title="Add user" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <Field label="Name" help={`${USER_NAME_RULE}.`} error={key !== '' && !USER_NAME.test(key) && 'Not a valid name.'}>
          <input data-autofocus autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label="Role">
          <select value={role} onChange={(event) => setRole(event.target.value as Role)}>
            {ROLES.map((candidate) => (
              <option key={candidate} value={candidate}>
                {ROLE_LABELS[candidate]}
              </option>
            ))}
          </select>
        </Field>
        <NewPasswordField value={password} onChange={setPassword} />
        <div className="row right">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!valid || pending}>
            Add user
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function ResetPassword({ user, onClose, onSaved }: DialogProps & { user: User }) {
  const [password, setPassword] = useState('');
  const { run, pending } = useAction();
  const valid = password.length >= MIN_PASSWORD_LENGTH;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (valid && (await run(async () => onSaved(await api.updateUser(user.name, { password })), `Password of ${user.name} reset`))) onClose();
  };

  return (
    <Dialog title={`Reset the password of ${user.name}`} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <NewPasswordField value={password} onChange={setPassword} />
        <div className="row right">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!valid || pending}>
            Reset password
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Another role for a user; saved only with the button, so moving through the select changes nothing yet. */
function ChangeRole({ user, onClose, onSaved }: DialogProps & { user: User }) {
  const [role, setRole] = useState(user.role);
  const { run, pending } = useAction();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (role !== user.role && (await run(async () => onSaved(await api.updateUser(user.name, { role })), `${user.name} is now ${withArticle(role)}`))) {
      onClose();
    }
  };

  return (
    <Dialog title={`Change the role of ${user.name}`} onClose={onClose}>
      <p className="dialog-message">The user is signed out at once.</p>
      <form className="stack" onSubmit={submit}>
        <Field label="Role">
          <select data-autofocus value={role} onChange={(event) => setRole(event.target.value as Role)}>
            {ROLES.map((candidate) => (
              <option key={candidate} value={candidate}>
                {ROLE_LABELS[candidate]}
              </option>
            ))}
          </select>
        </Field>
        <div className="row right">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={role === user.role || pending}>
            Change role
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
