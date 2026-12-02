import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { RecordEvent } from '../events.js';
import { ROLES } from '../shared/roles.js';
import type { NewUser, User, UserUpdate } from '../shared/types.js';
import type { UserStore } from '../users.js';
import { allow, signedIn } from './access.js';

const nameParams = z.object({ name: z.string() });
const role = z.enum(ROLES);

/** The users of the manager: `/api/users/...`, for owners. Every change answers with the whole list. */
export function userRoutes(app: FastifyInstance, users: UserStore, record: RecordEvent): void {
  app.get('/api/users', allow('users'), async (): Promise<User[]> => users.list());

  app.post('/api/users', allow('users'), async (request): Promise<User[]> => {
    const input: NewUser = z.object({ name: z.string(), role, password: z.string() }).parse(request.body);
    await users.create(input);
    record('changed', `User ${users.find(input.name.trim())!.name} added as ${input.role}`);
    return users.list();
  });

  /** A new role or password; either ends the user's sessions. */
  app.put('/api/users/:name', allow('users'), async (request): Promise<User[]> => {
    const changes: UserUpdate = z.object({ role: role.optional(), password: z.string().optional() }).parse(request.body);
    const { name } = nameParams.parse(request.params);
    const before = users.find(name)?.role;
    await users.update(name, changes, signedIn(request).name);
    const done = [changes.role !== undefined && changes.role !== before && `role set to ${changes.role}`, changes.password !== undefined && 'password reset'];
    if (done.some(Boolean)) record('changed', `User ${users.find(name)!.name}: ${done.filter(Boolean).join(', ')}`);
    return users.list();
  });

  app.delete('/api/users/:name', allow('users'), async (request): Promise<User[]> => {
    const { name } = nameParams.parse(request.params);
    const user = users.find(name);
    users.remove(name, signedIn(request).name);
    record('changed', `User ${user!.name} removed`);
    return users.list();
  });
}
