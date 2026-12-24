import type { FastifyReply, FastifyRequest } from 'fastify';
import { db, must } from './db.ts';

export class HttpError extends Error {
  constructor(public status: number, message: string, public code = 'error') { super(message); }
}

export interface AuthUser { id: string; email: string | null }
const tokenCache = new Map<string, { user: AuthUser; until: number }>();

/** Verifies the Supabase access token with Supabase Auth (signature, expiry, revocation). */
export async function requireUser(req: FastifyRequest): Promise<AuthUser> {
  const h = req.headers.authorization ?? '';
  const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!token || token.length > 4096) throw new HttpError(401, 'Sign in required', 'unauthenticated');
  const cached = tokenCache.get(token);
  if (cached && cached.until > Date.now()) return cached.user;
  const { data, error } = await db().auth.getUser(token);
  if (error || !data.user) throw new HttpError(401, 'Session expired. Sign in again.', 'unauthenticated');
  const user = { id: data.user.id, email: data.user.email ?? null };
  if (tokenCache.size > 5000) tokenCache.clear();
  tokenCache.set(token, { user, until: Date.now() + 30_000 });
  return user;
}

export type Role = 'owner' | 'admin' | 'viewer';

/** Server-side authorization: the user must be a member of `orgId` (with an editing role if `edit`). */
export async function requireMember(userId: string, orgId: string, edit = false): Promise<Role> {
  if (!/^[0-9a-f-]{36}$/i.test(orgId)) throw new HttpError(400, 'Invalid workspace id');
  const m = must(await db().from('organization_members').select('role').eq('org_id', orgId).eq('user_id', userId).maybeSingle(), 'membership');
  // Same response for "doesn't exist" and "not yours" so ids can't be probed.
  if (!m) throw new HttpError(404, 'Not found', 'not_found');
  if (edit && m.role === 'viewer') throw new HttpError(403, 'Your role cannot change this workspace', 'forbidden');
  return m.role as Role;
}

/** Loads a row by id and verifies the caller belongs to its org. Returns the row. */
export async function requireOwned<T extends { org_id: string }>(userId: string, table: string, id: string, cols = '*', edit = false): Promise<T> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(400, 'Invalid id');
  const row = must(await db().from(table).select(cols).eq('id', id).maybeSingle(), `${table} lookup`) as T | null;
  if (!row) throw new HttpError(404, 'Not found', 'not_found');
  await requireMember(userId, row.org_id, edit);
  return row;
}

export async function audit(orgId: string, actorId: string | null, action: string, entityType: string, entityId: string | null, details: Record<string, unknown> = {}) {
  const res = await db().from('activity_log').insert({ org_id: orgId, actor_id: actorId, action, entity_type: entityType, entity_id: entityId, details });
  if (res.error) console.error('audit log write failed', res.error.message);
}

export function sendError(reply: FastifyReply, err: unknown) {
  if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message, code: err.code });
  const anyErr = err as { validation?: unknown; statusCode?: number; message?: string; issues?: { path: (string | number)[]; message: string }[] };
  if (anyErr?.issues) return reply.code(400).send({ error: anyErr.issues.map(i => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), code: 'invalid' });
  if (anyErr?.statusCode && anyErr.statusCode < 500) return reply.code(anyErr.statusCode).send({ error: anyErr.message, code: 'invalid' });
  reply.log.error({ err }, 'request failed');
  return reply.code(500).send({ error: 'The server could not complete the request.', code: 'server_error' });
}
