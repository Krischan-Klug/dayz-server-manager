import type { FastifyInstance, FastifyRequest } from 'fastify';
import { actingAs } from '../actor.js';
import { HttpError } from '../errors.js';
import { can, type Permission } from '../shared/roles.js';
import type { SessionUser } from '../shared/types.js';
import type { Principal } from '../users.js';
import { RateLimit, type Auth } from './auth.js';

/**
 * Who may use a route: anyone (`public`), any signed-in user (`session`), anyone while the
 * first-run setup is open and afterwards whoever may change the accounts (`setup`), or whoever
 * holds the permission.
 */
export type Access = 'public' | 'session' | 'setup' | Permission;

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: Access;
  }
  interface FastifyRequest {
    /** The signed-in user, null without a valid session */
    user: Principal | null;
  }
}

/** The options of a route that say who may use it, with any others it needs. */
export const allow = <T extends object>(access: Access, options?: T) => ({ ...options, config: { access } });

/** The signed-in user of a route that needs a session. */
export function signedIn(request: FastifyRequest): Principal {
  if (!request.user) throw new HttpError(401, 'Not signed in');
  return request.user;
}

/** The user as the session API shows it. */
export const sessionUser = ({ name, role, builtIn }: Principal): SessionUser => ({ name, role, builtIn });

export interface AccessOptions {
  auth: Auth;
  /** The first-run setup is open to anyone: not done yet and no built-in owner to do it */
  setupOpen: () => boolean;
}

/**
 * Enforces what each `/api` route declares, before its body is read, and runs the request on
 * behalf of its user. A route that declares nothing fails at startup.
 */
export function accessControl(app: FastifyInstance, { auth, setupOpen }: AccessOptions): void {
  const openAttempts = new RateLimit(20);
  app.decorateRequest('user', null);

  app.addHook('onRoute', (route) => {
    if (route.url.startsWith('/api/') && route.config?.access === undefined) {
      throw new Error(`${String(route.method)} ${route.url} does not declare who may use it`);
    }
  });

  app.addHook('onRequest', (request, _reply, done) => {
    if (!request.url.startsWith('/api/')) return done();
    const user = auth.user(request.headers.cookie);
    request.user = user;
    // Only a route that does not exist has no declaration; it is answered to signed-in users alone.
    const access = request.routeOptions.config.access ?? 'session';
    try {
      if (access === 'setup' && setupOpen()) {
        // Anyone can reach these now; each of them can make the manager talk to Steam.
        if (request.method !== 'GET') openAttempts.take();
      } else if (access !== 'public') {
        if (!user) throw new HttpError(401, 'Not signed in');
        const permission = access === 'setup' ? 'accounts' : access;
        if (permission !== 'session' && !can(user.role, permission)) throw new HttpError(403, 'Your role does not allow this');
      }
    } catch (error) {
      return done(error as Error);
    }
    // Everything the request does, also what it starts and leaves running, is done on behalf of its user.
    if (user) actingAs(user.name, () => done());
    else done();
  });
}
