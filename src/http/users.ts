import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ROLES } from '../shared/roles.js';
import type { NewUser, User, UserUpdate } from '../shared/types.js';
import type { UserStore } from '../users.js';
import { allow, signedIn } from './access.js';

const nameParams = z.object({ name: z.string() });
const role = z.enum(ROLES);

/** The users of the manager: `/api/users/...`, for owners. Every change answers with the whole list. */
export function userRoutes(app: FastifyInstance, users: UserStore): void {
  app.get('/api/users', allow('users'), async (): Promise<User[]> => users.list());

  app.post('/api/users', allow('users'), async (request): Promise<User[]> => {
    const input: NewUser = z.object({ name: z.string(), role, password: z.string() }).parse(request.body);
    await users.create(input);
    return users.list();
  });

  /** A new role or password; either ends the user's sessions. */
  app.put('/api/users/:name', allow('users'), async (request): Promise<User[]> => {
    const changes: UserUpdate = z.object({ role: role.optional(), password: z.string().optional() }).parse(request.body);
    await users.update(nameParams.parse(request.params).name, changes, signedIn(request).name);
    return users.list();
  });

  app.delete('/api/users/:name', allow('users'), async (request): Promise<User[]> => {
    users.remove(nameParams.parse(request.params).name, signedIn(request).name);
    return users.list();
  });
}
