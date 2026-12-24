import { normalizeUid, parsePeople, presenceAt, badgeRecord, parseSchedule, withinSchedule, describeSchedule, type AccessSchedule, type BadgeRecord, type Person, type Severity } from '@echo/shared';
import { db, tableMissing } from './db.ts';
import type { DeviceCtx, EventRow } from './store.ts';

export interface Grant { personId: string; validUntil: string | null }

/** Reads needed for badge handling. The real one uses the service-role client; tests pass a fake. */
export interface AccessStore {
  people(orgId: string): Promise<Person[]>;
  /** Badge events for a room since a time, oldest first. */
  roomBadges(orgId: string, roomId: string, sinceIso: string): Promise<BadgeRecord[]>;
  /** Who may enter: everyone registered (null), or only these people. */
  roomGrants?(orgId: string, roomId: string): Promise<Grant[] | null>;
  /** The room's access hours (stored on the rules of its door sensors), raw. */
  roomSchedule?(orgId: string, roomId: string): Promise<unknown>;
}

/** What a scan means for the room's "occupied outside access hours" alert. */
export type AfterHoursAlert = { severity: Severity; title: string; detail: string } | 'clear' | null;

export const supabaseAccessStore: AccessStore = {
  async people(orgId) {
    const { data, error } = await db().from('organizations').select('settings').eq('id', orgId).maybeSingle();
    if (error) throw new Error(`people lookup failed: ${error.message}`);
    return parsePeople((data?.settings as Record<string, unknown> | null)?.people);
  },
  async roomBadges(orgId, roomId, sinceIso) {
    const { data, error } = await db().from('device_events').select('type, data, occurred_at').eq('org_id', orgId)
      .in('type', ['badge_in', 'badge_out']).eq('data->>room_id', roomId).gte('occurred_at', sinceIso)
      .order('occurred_at', { ascending: true }).limit(2000);
    if (error) throw new Error(`badge lookup failed: ${error.message}`);
    return (data ?? []).map(badgeRecord).filter((r): r is BadgeRecord => r !== null);
  },
  async roomGrants(orgId, roomId) {
    const room = await db().from('rooms').select('access_mode').eq('id', roomId).eq('org_id', orgId).maybeSingle();
    if (tableMissing(room.error)) return null; // database update 20261223120000 not applied yet: every room is open
    if (room.error) throw new Error(`room permission lookup failed: ${room.error.message}`);
    if (room.data?.access_mode !== 'restricted') return null;
    const { data, error } = await db().from('room_access_grants').select('person_id, valid_until').eq('org_id', orgId).eq('room_id', roomId).is('revoked_at', null);
    if (error) throw new Error(`room permission lookup failed: ${error.message}`);
    return data.map(g => ({ personId: g.person_id as string, validUntil: g.valid_until as string | null }));
  },
  async roomSchedule(orgId, roomId) {
    const { data: devs } = await db().from('devices').select('id').eq('org_id', orgId).eq('room_id', roomId);
    const ids = (devs ?? []).map(d => d.id as string);
    if (!ids.length) return null;
    const { data: sensors } = await db().from('sensors').select('id').eq('org_id', orgId).eq('metric', 'door').in('device_id', ids);
    const sids = (sensors ?? []).map(x => x.id as string);
    if (!sids.length) return null;
    const { data: rules } = await db().from('alert_rules').select('notify').eq('org_id', orgId).in('sensor_id', sids);
    return (rules ?? []).map(r => (r.notify as Record<string, unknown> | null)?.schedule).find(x => parseSchedule(x)?.enabled) ?? null;
  }
};
const SCHEDULE_TTL_MS = 15_000;

const PEOPLE_TTL_MS = 30_000;
/** Presence is rebuilt from this much history when the server (re)starts. */
const HISTORY_MS = 7 * 24 * 3600 * 1000;

/**
 * Turns `badge_scan` events from room readers into an entry/exit log. The UID → person mapping is the workspace's own
 * list; presence is per room and toggles on each scan of a known badge.
 */
export class AccessControl {
  private people = new Map<string, { at: number; byUid: Map<string, Person> }>();
  /** `${orgId}|${roomId}` → records (in memory, ahead of the event buffer that is flushed to the DB). */
  private rooms = new Map<string, { loaded: Promise<void>; records: BadgeRecord[] }>();

  private schedules = new Map<string, { at: number; s: AccessSchedule | null }>();

  /** Forget what was read from the database: another server may have written since. */
  reset() { for (const m of [this.people, this.rooms, this.schedules, this.grants]) m.clear(); }

  constructor(private store: AccessStore, private now: () => number = Date.now) {}

  private grants = new Map<string, { at: number; g: Grant[] | null }>();
  invalidateGrants(roomId: string) { this.grants.delete(roomId); }

  /** May this person enter? null: could not be checked. */
  private async allowed(orgId: string, roomId: string, personId: string, at: Date): Promise<boolean | null> {
    let c = this.grants.get(roomId);
    if (!c || this.now() - c.at > PEOPLE_TTL_MS) {
      try { c = { at: this.now(), g: await this.store.roomGrants?.(orgId, roomId) ?? null }; }
      catch { return null; }
      this.grants.set(roomId, c);
    }
    return !c.g || c.g.some(g => g.personId === personId && (!g.validUntil || Date.parse(g.validUntil) > at.getTime()));
  }

  invalidateSchedules() { this.schedules.clear(); }

  private async schedule(orgId: string, roomId: string): Promise<AccessSchedule | null> {
    const k = `${orgId}|${roomId}`;
    const c = this.schedules.get(k);
    if (c && this.now() - c.at < SCHEDULE_TTL_MS) return c.s;
    const s = parseSchedule(await this.store.roomSchedule?.(orgId, roomId).catch(() => null));
    this.schedules.set(k, { at: this.now(), s });
    return s;
  }

  invalidatePeople(orgId: string) { this.people.delete(orgId); }

  private async person(orgId: string, uid: string): Promise<Person | null> {
    let c = this.people.get(orgId);
    if (!c || this.now() - c.at > PEOPLE_TTL_MS) {
      c = { at: this.now(), byUid: new Map((await this.store.people(orgId)).map(p => [p.uid, p])) };
      this.people.set(orgId, c);
    }
    return c.byUid.get(uid) ?? null;
  }

  private room(orgId: string, roomId: string) {
    const k = `${orgId}|${roomId}`;
    let r = this.rooms.get(k);
    if (!r) {
      const entry: { loaded: Promise<void>; records: BadgeRecord[] } = { records: [], loaded: Promise.resolve() };
      entry.loaded = this.store.roomBadges(orgId, roomId, new Date(this.now() - HISTORY_MS).toISOString())
        .then(rs => { entry.records = [...rs, ...entry.records]; })
        .catch(() => { this.rooms.delete(k); }); // retried on the next scan
      this.rooms.set(k, entry);
      r = entry;
    }
    return r;
  }

  async presenceAt(orgId: string, roomId: string, at: Date) {
    const r = this.room(orgId, roomId);
    await r.loaded;
    return presenceAt(r.records, roomId, at);
  }

  /** People inside a room now and the last person who entered (for alert messages). */
  async presence(orgId: string, roomId: string | null) {
    if (!roomId) return null;
    const r = this.room(orgId, roomId);
    await r.loaded;
    return presenceAt(r.records, roomId, new Date(this.now()));
  }

  /** Handles one scan and returns the event to store (null when the UID is not a card UID) and the after-hours alert state. */
  async onScan(device: DeviceCtx, rawUid: unknown, at: Date): Promise<{ event: EventRow; alert: AfterHoursAlert } | null> {
    const r = await this.scan(device, rawUid, at);
    if (!r) return null;
    if (!device.roomId) return { event: r, alert: null };
    // Access hours: entering outside them is flagged in the log, and the room is "occupied outside access hours"
    // (an alert, pushed to phones when critical) for as long as anyone is inside outside the hours.
    const sched = await this.schedule(device.orgId, device.roomId);
    const outside = Boolean(sched?.enabled && !withinSchedule(sched, at));
    if (outside && r.type === 'badge_in') {
      r.severity = 'warning';
      r.message = `${r.message} outside access hours`;
      r.data = { ...(r.data as object), after_hours: true };
    }
    if (outside && (r.type === 'badge_unknown' || r.type === 'badge_denied')) r.data = { ...(r.data as object), after_hours: true };
    const room = this.room(device.orgId, device.roomId);
    const inside = presenceAt(room.records, device.roomId, at).inside;
    const alert: AfterHoursAlert = outside && inside.length
      ? { severity: sched!.severity, title: `Room occupied outside access hours (${device.name})`,
          detail: `${describeSchedule(sched!)}. Inside now: ${inside.map(x => x.person ?? x.uid).join(', ')}.` }
      : 'clear';
    return { event: r, alert };
  }

  private async scan(device: DeviceCtx, rawUid: unknown, at: Date): Promise<EventRow | null> {
    const uid = normalizeUid(rawUid);
    if (!uid) return null;
    const p = await this.person(device.orgId, uid);
    const base = { org_id: device.orgId, device_id: device.id, occurred_at: at.toISOString() };
    if (!p) {
      return { ...base, type: 'badge_unknown', severity: 'warning', message: `Unknown badge ${uid} scanned on ${device.name}`,
        data: { uid, room_id: device.roomId } };
    }
    if (!device.roomId) {
      return { ...base, type: 'badge_unknown', severity: 'warning', message: `${p.name} scanned on ${device.name}, which is not in a room`,
        data: { uid, person: p.name, person_id: p.id, room_id: null } };
    }
    const r = this.room(device.orgId, device.roomId);
    await r.loaded;
    const inside = presenceAt(r.records, device.roomId, at).inside.some(x => x.uid === uid);
    const direction = inside ? 'out' : 'in';
    // Leaving is always recorded as leaving, also when the permission ended meanwhile.
    const may = inside ? true : await this.allowed(device.orgId, device.roomId, p.id, at);
    if (may === false) {
      return { ...base, type: 'badge_denied', severity: 'warning', message: `${p.name} used a badge on ${device.name} without permission for this room`,
        data: { uid, person: p.name, person_id: p.id, role: p.role ?? null, room_id: device.roomId, direction: 'denied' } };
    }
    r.records.push({ uid, person: p.name, personId: p.id, roomId: device.roomId, direction, at: at.toISOString() });
    if (r.records.length > 5000) r.records.splice(0, r.records.length - 5000);
    return { ...base, type: direction === 'in' ? 'badge_in' : 'badge_out', severity: 'info',
      message: `${p.name} ${direction === 'in' ? 'entered' : 'left'} (badge on ${device.name})`,
      data: { uid, person: p.name, person_id: p.id, role: p.role ?? null, room_id: device.roomId, direction, ...(may === null ? { permission_unchecked: true } : {}) } };
  }
}
