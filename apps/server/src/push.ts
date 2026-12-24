import * as webpush from 'web-push';
import { config } from './config.ts';
import { db } from './db.ts';
import type { AccessControl } from './access.ts';
import type { EngineLog } from './engine.ts';

export interface PushSub { endpoint: string; keys: { p256dh: string; auth: string }; ua?: string; at?: string }

/**
 * Push services of the browsers that support Web Push. The server only ever POSTs to these, so a stored
 * subscription cannot be used to make it call an arbitrary (e.g. internal) address.
 */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^(.+\.)?push\.services\.mozilla\.com$/, /^web\.push\.apple\.com$/, /^(.+\.)?push\.apple\.com$/, /^(.+\.)?notify\.windows\.com$/];

export function parseSubscription(v: unknown): PushSub | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const keys = (o.keys ?? {}) as Record<string, unknown>;
  if (typeof o.endpoint !== 'string' || o.endpoint.length > 1000 || typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string') return null;
  if (keys.p256dh.length > 200 || keys.auth.length > 100) return null;
  let url: URL;
  try { url = new URL(o.endpoint); } catch { return null; }
  if (url.protocol !== 'https:' || url.port !== '' || !PUSH_HOSTS.some(h => h.test(url.hostname))) return null;
  return { endpoint: url.toString(), keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

const MAX_SUBS_PER_USER = 10;
const REPEAT_MS = 60_000;

export class Notifier {
  private sent = new Map<string, number>();
  readonly enabled: boolean;

  constructor(private log: EngineLog, private access?: AccessControl) {
    this.enabled = Boolean(config.push.publicKey && config.push.privateKey);
    if (this.enabled) webpush.setVapidDetails(config.push.subject, config.push.publicKey, config.push.privateKey);
  }

  private async prefs(userId: string): Promise<Record<string, unknown>> {
    const { data, error } = await db().from('profiles').select('preferences').eq('id', userId).maybeSingle();
    if (error) throw new Error(`profile lookup failed: ${error.message}`);
    return (data?.preferences as Record<string, unknown> | null) ?? {};
  }
  private async setSubs(userId: string, prefs: Record<string, unknown>, subs: PushSub[]) {
    const { error } = await db().from('profiles').update({ preferences: { ...prefs, push: subs } }).eq('id', userId);
    if (error) throw new Error(`profile update failed: ${error.message}`);
  }
  private subsOf(prefs: Record<string, unknown>): PushSub[] {
    return Array.isArray(prefs.push) ? (prefs.push as unknown[]).map(parseSubscription).filter((s): s is PushSub => s !== null) : [];
  }

  async subscribe(userId: string, sub: PushSub, ua: string) {
    const prefs = await this.prefs(userId);
    const subs = this.subsOf(prefs).filter(s => s.endpoint !== sub.endpoint);
    subs.push({ ...sub, ua: ua.slice(0, 120), at: new Date().toISOString() });
    await this.setSubs(userId, prefs, subs.slice(-MAX_SUBS_PER_USER));
    return subs.length;
  }

  async unsubscribe(userId: string, endpoint: string) {
    const prefs = await this.prefs(userId);
    await this.setSubs(userId, prefs, this.subsOf(prefs).filter(s => s.endpoint !== endpoint));
  }

  /** Sends to every phone/browser of one user; drops subscriptions the push service says are gone. Returns sends that worked. */
  private async sendToUser(userId: string, payload: Record<string, unknown>): Promise<number> {
    const prefs = await this.prefs(userId);
    const subs = this.subsOf(prefs);
    if (!subs.length) return 0;
    let okCount = 0;
    const gone: string[] = [];
    await Promise.all(subs.map(async s => {
      try {
        await webpush.sendNotification(s, JSON.stringify(payload), { TTL: 3600, urgency: 'high' });
        okCount++;
      } catch (err) {
        const code = (err as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) gone.push(s.endpoint);
        else this.log.warn({ code, host: new URL(s.endpoint).hostname }, 'push send failed');
      }
    }));
    if (gone.length) await this.setSubs(userId, prefs, subs.filter(s => !gone.includes(s.endpoint))).catch(() => {});
    return okCount;
  }

  async test(userId: string) {
    return this.sendToUser(userId, { title: 'Echo Chamber test alert', body: 'Critical alerts will arrive like this, even with the app closed.', url: '/incidents', tag: 'echo-test', critical: true });
  }

  /** A critical incident: every member of the workspace who did not turn critical alerts off gets a push. */
  async critical(inc: { id: string; org_id: string; room_id: string | null; title: string; detail: string }) {
    if (!this.enabled) return;
    const last = this.sent.get(inc.id) ?? 0;
    if (Date.now() - last < REPEAT_MS) return;
    this.sent.set(inc.id, Date.now());
    if (this.sent.size > 2000) this.sent.clear();
    try {
      const [{ data: members }, { data: room }] = await Promise.all([
        db().from('organization_members').select('user_id').eq('org_id', inc.org_id),
        inc.room_id ? db().from('rooms').select('name').eq('id', inc.room_id).maybeSingle() : Promise.resolve({ data: null })
      ]);
      let who = '';
      const pres = await this.access?.presence(inc.org_id, inc.room_id).catch(() => null);
      if (pres) {
        const p = pres.inside[0] ?? pres.lastEntry;
        if (p?.person) who = ` ${pres.inside.length ? 'Inside now' : 'Last in'}: ${p.person} (${new Date(p.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}).`;
      }
      const payload = {
        title: `CRITICAL${room?.name ? ` · ${room.name}` : ''}`,
        body: `${inc.title}.${inc.detail ? ` ${inc.detail}` : ''}${who}`.slice(0, 300),
        url: `/incidents?id=${inc.id}`, tag: inc.id, critical: true
      };
      for (const m of members ?? []) {
        const prefs = await this.prefs(m.user_id).catch(() => ({} as Record<string, unknown>));
        if (prefs.notifyCritical === false) continue;
        await this.sendToUser(m.user_id, payload).catch(err => this.log.warn({ err }, 'push failed'));
      }
    } catch (err) { this.log.error({ err }, 'critical push failed'); }
  }
}
