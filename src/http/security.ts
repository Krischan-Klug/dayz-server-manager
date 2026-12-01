import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError } from '../errors.js';

/** Hosts Steam serves Workshop preview images from, as `preview_url` of the Workshop API names them. */
const WORKSHOP_IMAGES = ['https://images.steamusercontent.com', 'https://steamuserimages-a.akamaihd.net'];

/**
 * What the UI may load: everything from the manager itself, Workshop previews, and inline styles,
 * which the code editor sets on its elements. No frames, no plugins, no foreign forms.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: ${WORKSHOP_IMAGES.join(' ')}`,
  "connect-src 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

const HEADERS = {
  'content-security-policy': CONTENT_SECURITY_POLICY,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Whether a state-changing request comes from the UI itself. Browsers say where a request comes
 * from in `Sec-Fetch-Site`, older ones at least in `Origin`. A request with neither does not come
 * from a browser page, so no other site can have sent it; it still needs the session cookie.
 */
function sameOrigin(request: FastifyRequest): boolean {
  const site = request.headers['sec-fetch-site'];
  if (site !== undefined) return site === 'same-origin';
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === request.headers.host;
  } catch {
    return false;
  }
}

/** Security headers on every response, and requests from other sites refused before anything else runs. */
export function securityHooks(app: FastifyInstance): void {
  app.addHook('onRequest', async (request, reply) => {
    reply.headers(HEADERS);
    if (request.url.startsWith('/api/') && !SAFE_METHODS.has(request.method) && !sameOrigin(request)) {
      throw new HttpError(403, 'Requests from other sites are not accepted');
    }
  });
}
