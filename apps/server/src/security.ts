/**
 * Incident detection for the security center. It looks at what the platform already records (badge scans, doors, commands,
 * configuration changes, lost devices) and opens a case when things happened close together.
 *
 * A case lists people and accounts whose activity was NEAR the event, why they are listed, and other explanations. It never
 * names a culprit: that is for an administrator to decide.
 */
import { badgeRecord, type BadgeRecord, type Severity } from '@echo/shared';
import { db, must, tableMissing } from './db.ts';
import type { AccessControl } from './access.ts';
import type { EngineLog } from './engine.ts';
import type { DeviceCtx, EventRow } from './store.ts';

const MIN = 60_000;
/** How far back an access or a change still counts as close to a failure. */
export const ACCESS_WINDOW_MS = 15 * MIN, CONFIG_WINDOW_MS = 30 * MIN;
const TOGETHER_MS = 2 * MIN, UNKNOWN_WINDOW_MS = 10 * MIN, UNKNOWN_LIMIT = 3;
/** Messages arrive with a little delay: things shortly after the last message still belong to it. */
const AFTER_MS = MIN;

export type CaseKind = 'failure_after_access' | 'config_before_failure' | 'unauthorized_access' | 'unknown_badges' | 'multiple_devices_lost';
export interface Activity { id: number; actor_id: string | null; action: string; entity_type: string | null; entity_id: string | null; details: Record<string, unknown>; created_at: string }
export interface StoredEvent { id: number; device_id: string | null; type: string; severity: string; message: string | null; data: Record<string, unknown> | null; occurred_at: string }
export interface Evidence { at: string; source: 'event' | 'activity' | 'device'; ref: string | null; text: string }
export interface CasePerson { subject_type: 'person' | 'account' | 'badge'; subject_id: string; name: string; relevance: 'low' | 'medium' | 'high'; reasons: string[] }
export interface NewCase { org_id: string; room_id: string | null; device_id: string | null; kind: CaseKind; severity: Severity; title: string; report: string; evidence: Evidence[]; dedupe_key: string; occurred_at: string }

export interface SecurityStore {
  /** Events of these devices, and configuration changes in the workspace, between two times. */
  events(orgId: string, roomId: string | null, deviceId: string, from: string, to: string): Promise<StoredEvent[]>;
  activity(orgId: string, from: string, to: string): Promise<Activity[]>;
  names(userIds: string[]): Promise<Map<string, string>>;
  /** An unfinished case about the same thing. */
  openCase(orgId: string, kinds: CaseKind[], about: { deviceId?: string; roomId?: string; subjectId?: string }): Promise<string | null>;
  /** null: the same case exists already. */
  create(c: NewCase, people: CasePerson[]): Promise<string | null>;
  note(orgId: string, caseId: string, action: string, note: string): Promise<void>;
}

const CONFIG_ACTIONS: Record<string, string> = {
  device_updated: 'renamed or moved the device', update_devices: 'changed the device settings', device_secret_rotated: 'replaced the key of the device',
  device_config_changed: 'changed the board, wiring or sensors', device_program_uploaded: 'uploaded a new program', sensors_added: 'added sensors',
  sensor_removed: 'removed a sensor', firmware_uploaded: 'uploaded firmware', command_sent: 'sent a command to the device', room_reslugged: 'changed the address of the room'
};
const clock = (iso: string) => `${iso.slice(11, 19)} UTC`;
const ago = (ms: number) => { const m = Math.round(ms / MIN); return m < 1 ? 'less than a minute' : m === 1 ? '1 minute' : `${m} minutes`; };

export interface Finding { kind: CaseKind; people: CasePerson[]; evidence: Evidence[] }

/** Pure: what was close to the moment a device went silent? null = nothing, an ordinary outage. */
export function correlate(p: { device: { id: string; name: string; roomId: string | null }; lastSeen: number; events: StoredEvent[]; activity: Activity[]; inside: BadgeRecord[]; names: Map<string, string> }): Finding | null {
  const { device, lastSeen } = p, end = lastSeen + AFTER_MS, evidence: Evidence[] = [], people = new Map<string, CasePerson>();
  const rank = { low: 0, medium: 1, high: 2 };
  const add = (type: CasePerson['subject_type'], id: string, name: string, relevance: CasePerson['relevance'], reason: string) => {
    const k = `${type}:${id}`, c = people.get(k) ?? { subject_type: type, subject_id: id, name, relevance, reasons: [] };
    if (rank[relevance] > rank[c.relevance]) c.relevance = relevance;
    if (!c.reasons.includes(reason)) c.reasons.push(reason);
    people.set(k, c);
  };
  let access = false, changed = false;
  for (const e of p.events) {
    const t = Date.parse(e.occurred_at), before = lastSeen - t;
    if (t > end || before > ACCESS_WINDOW_MS) continue;
    const b = badgeRecord({ type: e.type, data: e.data, occurred_at: e.occurred_at });
    if (b) {
      if (b.roomId !== device.roomId) continue;
      access = true;
      const when = before >= 0 ? `${ago(before)} before the last message` : 'right after the last message', late = e.data?.after_hours ? ', outside access hours' : '';
      const what = b.direction === 'in' ? 'entered the room' : b.direction === 'out' ? 'left the room' : b.direction === 'denied' ? 'used a badge without permission' : 'unknown badge used';
      add(b.personId ? 'person' : 'badge', b.personId ?? b.uid, b.person ?? `Unknown badge ${b.uid}`,
        b.direction === 'denied' || b.direction === 'unknown' || late || before <= 5 * MIN ? 'medium' : 'low', `${what[0].toUpperCase()}${what.slice(1)} ${when}${late}`);
    } else if (e.type === 'door_opened' || e.type === 'motion_detected' || e.type.startsWith('command_')) access ||= e.type === 'door_opened';
    else continue;
    evidence.push({ at: e.occurred_at, source: 'event', ref: String(e.id), text: e.message && b ? e.message : `${e.type.replace(/_/g, ' ')}${e.message ? `: ${e.message}` : ''}` });
  }
  for (const a of p.activity) {
    const t = Date.parse(a.created_at), before = lastSeen - t, what = CONFIG_ACTIONS[a.action];
    if (!what || !a.actor_id || t > end || before > CONFIG_WINDOW_MS) continue;
    if (!(a.entity_id === device.id || a.details.device_id === device.id || (a.action === 'room_reslugged' && a.entity_id === device.roomId))) continue;
    changed = true;
    const name = p.names.get(a.actor_id) ?? 'Account without a name';
    add('account', a.actor_id, name, before <= 10 * MIN ? 'high' : 'medium', `${what[0].toUpperCase()}${what.slice(1)} ${before >= 0 ? `${ago(before)} before the last message` : 'right after the last message'}`);
    evidence.push({ at: a.created_at, source: 'activity', ref: String(a.id), text: `${name} ${what}` });
  }
  if (!access && !changed) return null;
  for (const b of p.inside) add('person', b.personId ?? b.uid, b.person ?? b.uid, 'medium', `In the room at that moment (since ${clock(new Date(b.at).toISOString())})`);
  evidence.push({ at: new Date(lastSeen).toISOString(), source: 'device', ref: device.id, text: `Last message from ${device.name}` });
  evidence.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return { kind: changed ? 'config_before_failure' : 'failure_after_access', evidence, people: [...people.values()].sort((a, b) => rank[b.relevance] - rank[a.relevance]) };
}

const OTHER_CAUSES = 'Other causes to check first: power or USB cable, Wi-Fi or internet outage, a crashed or damaged board.';
const CAREFUL = 'The people listed were close to the event in time or place. This does not show that anyone caused it.';
function report(what: string, evidence: Evidence[], people: CasePerson[], causes = OTHER_CAUSES) {
  return [what, '', 'What happened around it:', ...evidence.map(e => `- ${clock(e.at)}: ${e.text}`), '',
    people.length ? `Possibly related: ${people.map(p => p.name).join(', ')}.` : 'Nobody could be linked to this.', CAREFUL, causes].join('\n').slice(0, 8000);
}

export const supabaseSecurityStore: SecurityStore = {
  async events(orgId, roomId, deviceId, from, to) {
    const cols = 'id, device_id, type, severity, message, data, occurred_at';
    const ids = roomId ? (must(await db().from('devices').select('id').eq('org_id', orgId).eq('room_id', roomId), 'room devices') ?? []).map((d: { id: string }) => d.id) : [deviceId];
    return must(await db().from('device_events').select(cols).eq('org_id', orgId).in('device_id', ids.length ? ids : [deviceId]).gte('occurred_at', from).lte('occurred_at', to)
      .not('type', 'in', '(online,offline_timeout,mqtt_connected,invalid_payload)').order('occurred_at').limit(300), 'events') as unknown as StoredEvent[] ?? [];
  },
  async activity(orgId, from, to) {
    return must(await db().from('activity_log').select('id, actor_id, action, entity_type, entity_id, details, created_at').eq('org_id', orgId)
      .gte('created_at', from).lte('created_at', to).order('created_at').limit(300), 'activity') as Activity[] ?? [];
  },
  async names(ids) {
    if (!ids.length) return new Map();
    return new Map((must(await db().from('profiles').select('id, full_name').in('id', ids), 'names') ?? []).filter((p: { full_name: string | null }) => p.full_name).map((p: { id: string; full_name: string }) => [p.id, p.full_name]));
  },
  async openCase(orgId, kinds, about) {
    let q = db().from('security_cases').select('id, security_case_people(subject_id)').eq('org_id', orgId).in('kind', kinds).in('status', ['new', 'investigating']);
    if (about.deviceId) q = q.eq('device_id', about.deviceId);
    if (about.roomId) q = q.eq('room_id', about.roomId);
    const { data, error } = await q.order('occurred_at', { ascending: false }).limit(50);
    if (error) throw error;
    return data.find(c => !about.subjectId || (c.security_case_people as { subject_id: string }[]).some(p => p.subject_id === about.subjectId))?.id ?? null;
  },
  async create(c, people) {
    const { data, error } = await db().from('security_cases').insert(c).select('id').single();
    if (error?.code === '23505') return null;
    if (error) throw error;
    if (people.length) {
      const r = await db().from('security_case_people').insert(people.map(p => ({ ...p, org_id: c.org_id, case_id: data.id })));
      if (r.error) { await db().from('security_cases').delete().eq('id', data.id); throw r.error; } // never a case with half its evidence
    }
    return data.id;
  },
  async note(orgId, caseId, action, note) {
    const { error } = await db().from('security_case_log').insert({ org_id: orgId, case_id: caseId, action, note: note.slice(0, 2000) });
    if (error) throw error;
  }
};

export class SecurityMonitor {
  private lost: { device: DeviceCtx; at: number; seen: number }[] = [];
  private unknown = new Map<string, { uid: string; at: number; event: EventRow }[]>();
  private missing = false;
  private queue: Promise<void> = Promise.resolve();
  private started: number;

  constructor(private store: SecurityStore, private log: EngineLog, private access: Pick<AccessControl, 'presenceAt'> | null,
              private outageSince: (t: number) => boolean = () => false, private now: () => number = Date.now) { this.started = now(); }

  /** One at a time, so two devices lost together are seen as one thing. Never throws. */
  private run(job: () => Promise<void>): Promise<void> {
    this.queue = this.queue.then(job).catch(err => {
      if (tableMissing(err)) {
        if (!this.missing) { this.missing = true; this.log.warn({}, 'security cases need the database update 20261223120000_device_setup_and_security.sql'); }
      } else this.log.error({ err }, 'security check failed');
    });
    return this.queue;
  }

  deviceLost(device: DeviceCtx, seen: number): Promise<void> {
    // The platform itself was away: a silent device says nothing then.
    if (seen < this.started || this.outageSince(seen)) return Promise.resolve();
    return this.run(async () => {
      const at = this.now(), iso = new Date(seen).toISOString();
      this.lost = this.lost.filter(l => at - l.at < 60 * MIN && l.device.id !== device.id);
      const together = device.roomId ? this.lost.filter(l => l.device.roomId === device.roomId && Math.abs(l.seen - seen) <= TOGETHER_MS) : [];
      this.lost.push({ device, at, seen });
      const from = new Date(seen - CONFIG_WINDOW_MS).toISOString(), to = new Date(seen + AFTER_MS).toISOString();
      const [events, activity, inside] = await Promise.all([this.store.events(device.orgId, device.roomId, device.id, from, to), this.store.activity(device.orgId, from, to),
        device.roomId && this.access ? this.access.presenceAt(device.orgId, device.roomId, new Date(seen)).then(p => p.inside) : Promise.resolve([] as BadgeRecord[])]);
      const names = await this.store.names([...new Set(activity.map(a => a.actor_id).filter((x): x is string => Boolean(x)))]);
      const found = correlate({ device, lastSeen: seen, events, activity, inside, names });

      if (together.length) {
        const open = await this.store.openCase(device.orgId, ['multiple_devices_lost'], { roomId: device.roomId! });
        const all = [...together.map(l => l.device.name), device.name];
        if (open) return this.store.note(device.orgId, open, 'happened_again', `${device.name} also stopped answering. Last message: ${iso}.`);
        const evidence: Evidence[] = [...together.map(l => ({ at: new Date(l.seen).toISOString(), source: 'device' as const, ref: l.device.id, text: `Last message from ${l.device.name}` })),
          ...(found?.evidence ?? [{ at: iso, source: 'device' as const, ref: device.id, text: `Last message from ${device.name}` }])].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
        const people = found?.people ?? [];
        await this.store.create({ org_id: device.orgId, room_id: device.roomId, device_id: null, kind: 'multiple_devices_lost', severity: 'critical', occurred_at: iso,
          title: `${all.length} devices in the same room stopped answering together`, evidence, dedupe_key: `multi|${device.roomId}|${iso.slice(0, 16)}`,
          report: report(`${all.join(', ')} stopped sending within 2 minutes of each other.`, evidence, people, 'Several devices at once usually means power, Wi-Fi or internet in that room. Check those first.') }, people);
        return;
      }
      if (!found) return;
      const open = await this.store.openCase(device.orgId, ['failure_after_access', 'config_before_failure'], { deviceId: device.id });
      if (open) return this.store.note(device.orgId, open, 'happened_again', `${device.name} stopped answering again. Last message: ${iso}. Close by: ${found.people.map(p => p.name).join(', ') || 'nobody known'}.`);
      const title = found.kind === 'config_before_failure' ? `${device.name} stopped answering after a change` : `${device.name} stopped answering after someone was in the room`;
      await this.store.create({ org_id: device.orgId, room_id: device.roomId, device_id: device.id, kind: found.kind, severity: 'warning', title: title.slice(0, 200), occurred_at: iso,
        evidence: found.evidence, dedupe_key: `lost|${device.id}|${iso}`, report: report(`${device.name} sent its last message at ${iso} and has been silent since.`, found.evidence, found.people) }, found.people);
    });
  }

  badge(device: DeviceCtx, e: EventRow): Promise<void> {
    const b = badgeRecord({ type: e.type, data: e.data, occurred_at: e.occurred_at ?? new Date(this.now()).toISOString() });
    if (!b || !device.roomId || (b.direction !== 'denied' && b.direction !== 'unknown')) return Promise.resolve();
    const ev = (x: EventRow): Evidence => ({ at: x.occurred_at!, source: 'event', ref: null, text: x.message });
    return this.run(async () => {
      if (b.direction === 'denied') {
        const id = b.personId ?? b.uid, open = await this.store.openCase(device.orgId, ['unauthorized_access'], { roomId: device.roomId!, subjectId: id });
        if (open) return this.store.note(device.orgId, open, 'happened_again', `${e.message} at ${b.at}.`);
        const people: CasePerson[] = [{ subject_type: 'person', subject_id: id, name: b.person ?? b.uid, relevance: 'high', reasons: ['Their badge was used without permission for this room'] }];
        await this.store.create({ org_id: device.orgId, room_id: device.roomId, device_id: device.id, kind: 'unauthorized_access', severity: 'warning', occurred_at: b.at, evidence: [ev(e)],
          title: `${b.person ?? 'Someone'} tried a restricted room`.slice(0, 200), dedupe_key: `denied|${device.roomId}|${id}|${b.at}`,
          report: report(e.message, [ev(e)], people, 'Other explanations: a missing permission, the wrong door, or a badge used by someone else.') }, people);
        return;
      }
      const t = Date.parse(b.at), list = (this.unknown.get(device.roomId!) ?? []).filter(x => t - x.at <= UNKNOWN_WINDOW_MS);
      list.push({ uid: b.uid, at: t, event: e });
      this.unknown.set(device.roomId!, list);
      if (list.length < UNKNOWN_LIMIT) return;
      this.unknown.delete(device.roomId!);
      const open = await this.store.openCase(device.orgId, ['unknown_badges'], { roomId: device.roomId! });
      if (open) return this.store.note(device.orgId, open, 'happened_again', `${list.length} more scans of unknown badges until ${b.at}.`);
      const evidence = list.map(x => ev(x.event)), uids = [...new Set(list.map(x => x.uid))];
      const people: CasePerson[] = uids.map(uid => ({ subject_type: 'badge', subject_id: uid, name: `Unknown badge ${uid}`, relevance: 'medium', reasons: [`Scanned ${list.filter(x => x.uid === uid).length}× within 10 minutes`] }));
      await this.store.create({ org_id: device.orgId, room_id: device.roomId, device_id: device.id, kind: 'unknown_badges', severity: 'warning', occurred_at: b.at, evidence,
        title: `Unknown badges tried ${list.length} times on ${device.name}`.slice(0, 200), dedupe_key: `unknown|${device.roomId}|${b.at}`,
        report: report(`Badges that are not registered were used ${list.length} times within 10 minutes.`, evidence, people, 'Other explanations: a new badge that is not registered yet, or a visitor.') }, people);
    });
  }
}
