import { can } from '../../../../src/shared/roles';
import { useUser } from '../../session';
import { Accounts } from './Accounts';
import { Users } from './Users';

/** Who may use the manager, and what the manager itself signs in with: each card for the roles that may see it. */
export function Access() {
  const { role } = useUser();
  return (
    <div className="stack">
      {can(role, 'users') && <Users />}
      {can(role, 'accounts') && <Accounts />}
    </div>
  );
}
