/** Room permissions and security cases. Reading goes straight to the database (row-level security: owners and admins only). */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parsePeople } from '@echo/shared';
import { audit, HttpError, requireMember, requireOwned, requireUser } from '../auth.ts';
import type { AccessControl } from '../access.ts';
import { db, must } from '../db.ts';

const idOf = (req: { params: unknown }) => (req.params as { id: string }).id;
type Room = { id: string; org_id: string; name: string };
/** From a status to the ones that may follow. A closed case can be reopened. */
const NEXT: Record<string, string[]> = {
  new: ['investigating', 'confirmed', 'dismissed', 'resolved'], investigating: ['confirmed', 'dismissed', 'resolved'],
  confirmed: ['investigating', 'resolved'], dismissed: ['investigating'], resolved: ['investigating']
};

export function securityRoutes(app: FastifyInstance, access: AccessControl) {
  // Names behind the accounts of a workspace, for its own members. No e-mail addresses.
  app.get('/api/orgs/:id/members', async req => {
    const user = await requireUser(req), orgId = z.uuid().parse(idOf(req));
    await requireMember(user.id, orgId);
    const members = must(await db().from('organization_members').select('user_id, role').eq('org_id', orgId), 'members') as { user_id: string; role: string }[];
    const names = must(await db().from('profiles').select('id, full_name').in('id', members.map(m => m.user_id)), 'names') as { id: string; full_name: string | null }[];
    return members.map(m => ({ id: m.user_id, role: m.role, name: names.find(n => n.id === m.user_id)?.full_name?.trim() || null }));
  });

  app.patch('/api/rooms/:id/access', async req => {
    const user = await requireUser(req), room = await requireOwned<Room>(user.id, 'rooms', idOf(req), 'id, org_id, name', true);
    const { mode } = z.object({ mode: z.enum(['open', 'restricted']) }).parse(req.body);
    must(await db().from('rooms').update({ access_mode: mode }).eq('id', room.id), 'room access');
    access.invalidateGrants(room.id);
    await audit(room.org_id, user.id, 'room_access_mode', 'room', room.id, { name: room.name, mode });
    return { mode };
  });

  app.post('/api/rooms/:id/grants', async req => {
    const user = await requireUser(req), room = await requireOwned<Room>(user.id, 'rooms', idOf(req), 'id, org_id, name', true);
    const body = z.object({ personId: z.string().min(1).max(64), validUntil: z.iso.datetime({ offset: true }).nullable().default(null) }).parse(req.body);
    if (body.validUntil && Date.parse(body.validUntil) <= Date.now()) throw new HttpError(400, 'The end date must be in the future.');
    const org = must(await db().from('organizations').select('settings').eq('id', room.org_id).single(), 'workspace');
    const person = parsePeople((org.settings as Record<string, unknown> | null)?.people).find(p => p.id === body.personId);
    if (!person) throw new HttpError(400, 'This person is not registered in the workspace.');
    const { data, error } = await db().from('room_access_grants').insert({ org_id: room.org_id, room_id: room.id, person_id: person.id, person_name: person.name, valid_until: body.validUntil, granted_by: user.id }).select('*').single();
    if (error?.code === '23505') throw new HttpError(409, `${person.name} already has permission for this room. Remove it first to change the end date.`);
    if (error) throw new Error(error.message);
    access.invalidateGrants(room.id);
    await audit(room.org_id, user.id, 'room_access_granted', 'room', room.id, { name: room.name, person: person.name, until: body.validUntil });
    return data;
  });

  app.delete('/api/grants/:id', async (req, reply) => {
    const user = await requireUser(req);
    const g = await requireOwned<{ id: string; org_id: string; room_id: string; person_name: string }>(user.id, 'room_access_grants', idOf(req), 'id, org_id, room_id, person_name', true);
    must(await db().from('room_access_grants').update({ revoked_at: new Date().toISOString(), revoked_by: user.id }).eq('id', g.id).is('revoked_at', null), 'revoke');
    access.invalidateGrants(g.room_id);
    await audit(g.org_id, user.id, 'room_access_revoked', 'room', g.room_id, { person: g.person_name });
    reply.code(204);
  });

  const log = async (orgId: string, caseId: string, actor: string, action: string, note: string | null) =>
    must(await db().from('security_case_log').insert({ org_id: orgId, case_id: caseId, actor_id: actor, action, note }), 'case history');

  app.patch('/api/security/cases/:id', async req => {
    const user = await requireUser(req);
    const c = await requireOwned<{ id: string; org_id: string; status: string; title: string }>(user.id, 'security_cases', idOf(req), 'id, org_id, status, title', true);
    const body = z.object({ status: z.enum(['new', 'investigating', 'confirmed', 'dismissed', 'resolved']), note: z.string().trim().max(2000).default('') }).parse(req.body);
    if (body.status === c.status) return { status: c.status };
    if (!NEXT[c.status]?.includes(body.status)) throw new HttpError(409, `A case cannot go from "${c.status}" to "${body.status}".`);
    if (['confirmed', 'dismissed', 'resolved'].includes(body.status) && !body.note) throw new HttpError(400, 'Write a short reason for this decision.');
    const rows = must(await db().from('security_cases').update({ status: body.status }).eq('id', c.id).eq('status', c.status).select('id'), 'case') as unknown[];
    if (!rows.length) throw new HttpError(409, 'Someone else changed this case just now. Look at it again.');
    await log(c.org_id, c.id, user.id, `status_${body.status}`, body.note || null);
    await audit(c.org_id, user.id, 'security_case_status', 'security_case', c.id, { title: c.title, from: c.status, to: body.status });
    return { status: body.status };
  });

  app.post('/api/security/cases/:id/notes', async req => {
    const user = await requireUser(req), c = await requireOwned<{ id: string; org_id: string }>(user.id, 'security_cases', idOf(req), 'id, org_id', true);
    const { note } = z.object({ note: z.string().trim().min(1).max(2000) }).parse(req.body);
    await log(c.org_id, c.id, user.id, 'note', note);
    return { ok: true };
  });

  app.patch('/api/security/people/:id', async req => {
    const user = await requireUser(req);
    const p = await requireOwned<{ id: string; org_id: string; case_id: string; name: string; review: string }>(user.id, 'security_case_people', idOf(req), 'id, org_id, case_id, name, review', true);
    const body = z.object({ review: z.enum(['possible', 'cleared', 'confirmed']), note: z.string().trim().max(2000).default('') }).parse(req.body);
    if (body.review === 'confirmed' && !body.note) throw new HttpError(400, 'Write what shows that this person was involved.');
    must(await db().from('security_case_people').update({ review: body.review, reviewed_by: user.id, reviewed_at: new Date().toISOString() }).eq('id', p.id), 'review');
    await log(p.org_id, p.case_id, user.id, `person_${body.review}`, `${p.name}${body.note ? `: ${body.note}` : ''}`);
    await audit(p.org_id, user.id, 'security_person_review', 'security_case', p.case_id, { name: p.name, from: p.review, to: body.review });
    return { review: body.review };
  });
}
