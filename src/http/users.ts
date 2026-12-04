import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { RecordEvent } from '../events.js';
import { ROLES } from '../shared/roles.js';
import type { NewUser, User, UserUpdate } from '../shared/types.js';
import type { UserStore } from '../users.js';
import { allow, signedIn } from './access.js';
import { nameParams } from './params.js';

const role = z.enum(ROLES);
const newUser = z.object({ name: z.string(), role, password: z.string() }) satisfies z.ZodType<NewUser>;
const userUpdate = z.object({ role: role.optional(), password: z.string().optional() }) satisfies z.ZodType<UserUpdate>;

/** The users of the manager: `/api/users/...`, for owners. A new or changed user is answered with that user. */
export function userRoutes(app: FastifyInstance, users: UserStore, record: RecordEvent): void {
  /** An existing user as the list shows it, by name in any case. */
  const listed = (name: string): User => {
    const { name: key } = users.find(name)!;
    return users.list().find((user) => user.name === key)!;
  };

  app.get('/api/users', allow('users'), async (): Promise<User[]> => users.list());

  app.post('/api/users', allow('users'), async (request): Promise<User> => {
    const input = newUser.parse(request.body);
    await users.create(input);
    const user = listed(input.name.trim());
    record('changed', `User ${user.name} added as ${input.role}`);
    return user;
  });

  /** A new role or password; either ends the user's sessions. */
  app.patch('/api/users/:name', allow('users'), async (request): Promise<User> => {
    const changes = userUpdate.parse(request.body);
    const { name } = nameParams.parse(request.params);
    const before = users.find(name)?.role;
    await users.update(name, changes, signedIn(request).name);
    const done = [changes.role !== undefined && changes.role !== before && `role set to ${changes.role}`, changes.password !== undefined && 'password reset'];
    const user = listed(name);
    if (done.some(Boolean)) record('changed', `User ${user.name}: ${done.filter(Boolean).join(', ')}`);
    return user;
  });

  app.delete('/api/users/:name', allow('users'), async (request) => {
    const { name } = nameParams.parse(request.params);
    const user = users.find(name);
    users.remove(name, signedIn(request).name);
    record('changed', `User ${user!.name} removed`);
    return { ok: true };
  });
}
