// Community Online Tools: who holds which of its roles. COT keeps a file per player in
// profiles/PermissionsFramework/Players/, named by the Steam64 ID when an admin made it, by the game's
// player ID (without its "=") when COT did, with the player's roles and stats COT counts. Only the
// roles are changed here, every other byte stays; nothing is deleted, the stats stay with the player.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { ConfigFiles } from '../../config/files.js';
import { HttpError } from '../../errors.js';
import { allow } from '../../http/access.js';
import type { Services } from '../../http/routes.js';
import { battlEyeGuid, playerId } from '../../players/ids.js';
import type { KnownPlayers } from '../../players/known.js';
import { names } from '../../shared/format.js';
import { MODULES } from '../../shared/modules.js';
import { STEAM64 } from '../../shared/players.js';
import type { CotAdmin, CotAdminInput, CotAdmins } from '../../shared/types.js';
import { parseObject, withChanges } from '../jsonedit.js';
import { changeModFiles, ensureActive, type ModuleDefinition } from '../module.js';

const PLAYERS = 'profiles/PermissionsFramework/Players';
const ROLES = 'profiles/PermissionsFramework/Roles';
/** The role every player has; the others are what makes an admin */
const EVERYONE = 'everyone';
/** The name of a player's file: a Steam64 ID, or the game's player ID without its "=" (COT's placeholder `Your_Steam64_ID` is neither) */
const PLAYER_FILE = /^(?:7656\d{13}|[A-Za-z0-9_-]{43})$/;
/** A player file as COT writes one: four spaces, no newline at the end; `Roles` is set after */
const NEW_FILE = [
  '{',
  '    "Roles": [],',
  '    "NameRestrictions": {},',
  '    "Stats": {',
  '        "TotalPlaytimeSec": 0,',
  '        "SessionCount": 0,',
  '        "FirstSeenUnix": 0,',
  '        "LastSeenUnix": 0,',
  '        "Deaths": 0,',
  '        "LongestLifeSec": 0,',
  '        "CurrentLifeStartUnix": 0',
  '    }',
  '}',
].join('\n');

const { title } = MODULES.cot;
const fileOf = (id: string) => `${PLAYERS}/${id}.json`;
const roleList = z.array(z.string()).min(1, 'Choose at least one role');
const addRequest = z.object({ steam64: z.string().trim().regex(STEAM64, 'Not a Steam64 ID (17 digits)'), roles: roleList }) satisfies z.ZodType<CotAdminInput>;
const idParams = z.object({ id: z.string().regex(PLAYER_FILE, 'Not a player file') });

/** The roles in a player file, null when it holds none in COT's form. */
function rolesIn(text: string): string[] | null {
  try {
    const roles = parseObject(text).Roles;
    return Array.isArray(roles) && roles.every((role) => typeof role === 'string') ? roles : null;
  } catch {
    return null;
  }
}

/** The roles there are, without `everyone`; refused before COT has made its folders. */
function rolesThere(files: ConfigFiles): string[] {
  const roleFiles = files.namesIn(ROLES);
  if (!roleFiles || !files.namesIn(PLAYERS)) throw new HttpError(409, `${title} has not written its permissions yet: start the server once`);
  return roleFiles.filter((name) => name.endsWith('.txt')).map((name) => name.slice(0, -4)).filter((role) => role !== EVERYONE);
}

/** The roles a save names, each one that exists, in the order of the role list. */
function checkedRoles(files: ConfigFiles, roles: string[]): string[] {
  const known = rolesThere(files);
  const unknown = roles.find((role) => !known.includes(role));
  if (unknown !== undefined) throw new HttpError(400, `There is no role ${unknown}`);
  return known.filter((role) => roles.includes(role));
}

/** A player file with `roles` besides `everyone`, which stays where it was; without roles, the player has `everyone` alone. */
function withRoles(text: string, roles: string[]): string {
  const current = rolesIn(text);
  if (current === null) throw new Error('The player file has no list of roles');
  const everyone = current.includes(EVERYONE) || roles.length === 0 ? [EVERYONE] : [];
  return withChanges(text, [{ path: ['Roles'], value: [...everyone, ...roles] }]);
}

function list(files: ConfigFiles, known: KnownPlayers): CotAdmins {
  const roles = rolesThere(files);
  const admins = (files.namesIn(PLAYERS) ?? []).flatMap((name): CotAdmin[] => {
    const id = name.replace(/\.json$/, '');
    if (id === name || !PLAYER_FILE.test(id)) return [];
    const text = files.text(fileOf(id));
    const held = (text !== null && rolesIn(text)?.filter((role) => role !== EVERYONE)) || [];
    if (held.length === 0) return [];
    const steam64 = STEAM64.test(id) ? id : null;
    return [{ id, steam64, name: (steam64 && known.get(battlEyeGuid(steam64))?.name) ?? null, roles: held }];
  });
  return { admins, roles };
}

/** The admins of COT: list, add, change roles, remove. */
function cotRoutes(app: FastifyInstance, services: Services): void {
  const { files, events, players } = services;
  const answer = () => list(files, players.known);
  /** A player in the history: the name when known, else the ID */
  const who = (id: string) => (STEAM64.test(id) && players.known.get(battlEyeGuid(id))?.name) || id;

  /** Sets the roles in a player's file, as `changeModFiles` says; creates the file when `create` and there is none. */
  const setRoles = (reply: FastifyReply, id: string, roles: string[], change: string, create = false) =>
    changeModFiles(
      services,
      reply,
      `Applying ${title} roles`,
      (changing) => {
        const text = files.text(fileOf(id)) ?? (create ? NEW_FILE : null);
        if (text === null) throw new Error(`${fileOf(id)} is gone`);
        const next = withRoles(text, roles);
        changing();
        files.write(fileOf(id), next);
        events.record('changed', `${title}: ${change}`);
      },
      answer,
    );

  /** Refuses a player without a file, or with one that holds no roles in COT's form. */
  const ensurePlayer = (id: string) => {
    const text = files.text(fileOf(id));
    if (text === null) throw new HttpError(404, 'No such player');
    if (rolesIn(text) === null) throw new HttpError(409, `${fileOf(id)} holds no list of roles; fix it under Config → Files`);
  };

  app.get('/api/modules/cot/admins', allow('config'), async (): Promise<CotAdmins> => {
    ensureActive(services, 'cot');
    return answer();
  });

  app.post('/api/modules/cot/admins', allow('config'), async (request, reply) => {
    ensureActive(services, 'cot');
    const { steam64, roles: asked } = addRequest.parse(request.body);
    const roles = checkedRoles(files, asked);
    // The player's file, if there is one: named by the Steam64 ID, or by the player ID when COT made it.
    const id = [steam64, playerId(steam64).replace(/=+$/, '')].find((candidate) => files.text(fileOf(candidate)) !== null) ?? steam64;
    const text = files.text(fileOf(id));
    if (text !== null) ensurePlayer(id);
    if (text !== null && rolesIn(text)?.some((role) => role !== EVERYONE)) throw new HttpError(409, `${who(steam64)} already has a role; change it in the list`);
    return setRoles(reply, id, roles, `${who(steam64)} added as ${names(roles)}`, true);
  });

  app.put('/api/modules/cot/admins/:id', allow('config'), async (request, reply) => {
    ensureActive(services, 'cot');
    const { id } = idParams.parse(request.params);
    const roles = checkedRoles(files, z.object({ roles: roleList }).parse(request.body).roles);
    ensurePlayer(id);
    return setRoles(reply, id, roles, `roles of ${who(id)} set to ${names(roles)}`);
  });

  app.delete('/api/modules/cot/admins/:id', allow('config'), async (request, reply) => {
    ensureActive(services, 'cot');
    const { id } = idParams.parse(request.params);
    rolesThere(files);
    ensurePlayer(id);
    return setRoles(reply, id, [], `${who(id)} has no role anymore`);
  });
}

export const COT_MODULE: ModuleDefinition = { routes: cotRoutes };
