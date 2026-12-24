import type { FastifyInstance } from 'fastify';
import { HttpError, requireMember, requireUser } from '../auth.ts';
import type { AccessControl } from '../access.ts';
import { parseSubscription, type Notifier } from '../push.ts';
import { config } from '../config.ts';

const UUID = /^[0-9a-f-]{36}$/i;

export function accessRoutes(app: FastifyInstance, access: AccessControl, notifier: Notifier) {
  // The workspace's people list changed (stored in organizations.settings by an admin, RLS-checked): reload it now.
  app.post('/api/orgs/:orgId/people/refresh', async req => {
    const user = await requireUser(req);
    const orgId = (req.params as { orgId: string }).orgId;
    if (!UUID.test(orgId)) throw new HttpError(400, 'Invalid workspace id');
    await requireMember(user.id, orgId);
    access.invalidatePeople(orgId);
    return { ok: true };
  });

  app.get('/api/push/config', async () => ({ enabled: notifier.enabled, publicKey: notifier.enabled ? config.push.publicKey : null }));

  app.post('/api/push/subscribe', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async req => {
    const user = await requireUser(req);
    if (!notifier.enabled) throw new HttpError(503, 'Push notifications are not configured on the server (VAPID keys missing).');
    const sub = parseSubscription((req.body as { subscription?: unknown } | null)?.subscription);
    if (!sub) throw new HttpError(400, 'This is not a browser push subscription from a supported push service.');
    return { ok: true, devices: await notifier.subscribe(user.id, sub, String(req.headers['user-agent'] ?? '')) };
  });

  app.post('/api/push/unsubscribe', async req => {
    const user = await requireUser(req);
    const endpoint = (req.body as { endpoint?: unknown } | null)?.endpoint;
    if (typeof endpoint !== 'string') throw new HttpError(400, 'endpoint is required');
    await notifier.unsubscribe(user.id, endpoint);
    return { ok: true };
  });

  app.post('/api/push/test', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async req => {
    const user = await requireUser(req);
    if (!notifier.enabled) throw new HttpError(503, 'Push notifications are not configured on the server (VAPID keys missing).');
    const sent = await notifier.test(user.id);
    if (!sent) throw new HttpError(400, 'No phone or browser is subscribed for your account yet.');
    return { ok: true, sent };
  });
}
