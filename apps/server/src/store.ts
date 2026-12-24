/**
 * Data access used by the MQTT ingest pipeline and the alert engine.
 * An interface so the engine can be unit-tested with an in-memory fake.
 */
import type { Severity } from '@echo/shared';
import { db, must } from './db.ts';

export interface SensorCtx { id: string; metric: string; enabled: boolean; severity: Severity; lastValue: number | null; lastAt: string | null }
export interface DeviceCtx {
  id: string; orgId: string; roomId: string | null; name: string; topicBase: string;
  /** Retired topic bases still accepted (grace period after rename/move). */
  aliases: string[];
  offlineAfterS: number; connection: 'never_connected' | 'online' | 'offline'; health: Severity;
  sensors: Map<string, SensorCtx>;
  loadedAt: number;
}
export interface RuleRow {
  sensor_id: string; enabled: boolean; warn_high: number | null; crit_high: number | null; warn_low: number | null; crit_low: number | null;
  hysteresis: number; bool_severity: Severity | null; max_delta_per_min: number | null; cooldown_s: number;
  notify?: Record<string, unknown> | null;
}
export interface IncidentRow {
  id: string; org_id: string; device_id: string; sensor_id: string | null; room_id: string | null; kind: string;
  severity: Severity; peak_severity: Severity; status: 'open' | 'acknowledged' | 'resolved'; title: string;
  peak_value: number | null; last_value: number | null; occurrences: number; condition_cleared_at: string | null; last_seen_at: string;
}
export interface TelemetryRow { org_id: string; device_id: string; sensor_id: string; value: number; recorded_at: string }
export interface EventRow { org_id: string; device_id: string | null; type: string; severity: 'info' | 'warning' | 'critical'; message: string; data?: Record<string, unknown>; occurred_at?: string }

export interface Store {
  deviceByUsername(username: string): Promise<{ id: string; secretHash: string } | null>;
  /** Device owning a topic base: its current base, or a base retired less than 7 days ago. */
  deviceByTopicBase(base: string): Promise<{ id: string; secretHash: string } | null>;
  deviceSecretHash(deviceId: string): Promise<string | null>;
  loadDevice(id: string): Promise<DeviceCtx | null>;
  createSensor(orgId: string, deviceId: string, metric: string): Promise<SensorCtx>;
  insertTelemetry(rows: TelemetryRow[]): Promise<void>;
  updateSensor(id: string, patch: Partial<{ last_value: number; last_at: string; severity: Severity }>): Promise<void>;
  updateDevice(id: string, patch: Record<string, unknown>): Promise<void>;
  insertEvents(rows: EventRow[]): Promise<void>;
  rulesForOrg(orgId: string): Promise<RuleRow[]>;
  openIncidents(): Promise<IncidentRow[]>;
  insertIncident(row: Omit<IncidentRow, 'id' | 'status' | 'occurrences' | 'condition_cleared_at' | 'last_seen_at'> & { detail: string; first_value: number | null }): Promise<IncidentRow | null>;
  findOpenIncident(deviceId: string, sensorId: string | null, kind: string): Promise<IncidentRow | null>;
  /** Returns false if the incident was resolved meanwhile (e.g. by a user). */
  updateIncident(id: string, patch: Record<string, unknown>): Promise<boolean>;
  onlineDevices(): Promise<{ id: string; last_seen_at: string | null }[]>;
}

const DEVICE_COLS = 'id, org_id, room_id, name, topic_base, offline_after_s, connection, health';

export const supabaseStore: Store = {
  async deviceByUsername(username) {
    const d = must(await db().from('devices').select('id').eq('mqtt_username', username).maybeSingle(), 'device lookup');
    if (!d) return null;
    const c = must(await db().from('device_credentials').select('secret_hash').eq('device_id', d.id).maybeSingle(), 'credential lookup');
    return c ? { id: d.id, secretHash: c.secret_hash } : null;
  },

  async deviceByTopicBase(base) {
    let d = must(await db().from('devices').select('id').eq('topic_base', base).maybeSingle(), 'device by topic');
    if (!d) {
      const since = new Date(Date.now() - 7 * 86400_000).toISOString();
      const a = must(await db().from('mqtt_topics').select('device_id').eq('topic_base', base).eq('active', false).gte('retired_at', since)
        .order('retired_at', { ascending: false }).limit(1).maybeSingle(), 'alias lookup');
      d = a ? { id: a.device_id } : null;
    }
    if (!d) return null;
    const secretHash = await this.deviceSecretHash(d.id);
    return secretHash ? { id: d.id, secretHash } : null;
  },

  async deviceSecretHash(deviceId) {
    const c = must(await db().from('device_credentials').select('secret_hash').eq('device_id', deviceId).maybeSingle(), 'credential lookup');
    return c?.secret_hash ?? null;
  },

  async loadDevice(id) {
    const d = must(await db().from('devices').select(DEVICE_COLS).eq('id', id).maybeSingle(), 'device load');
    if (!d) return null;
    const since = new Date(Date.now() - 7 * 86400_000).toISOString();
    const [sensors, aliases] = await Promise.all([
      db().from('sensors').select('id, metric, enabled, severity, last_value, last_at').eq('device_id', id),
      db().from('mqtt_topics').select('topic_base').eq('device_id', id).eq('active', false).gte('retired_at', since)
    ]);
    const map = new Map<string, SensorCtx>();
    for (const s of must(sensors, 'sensors load') ?? []) {
      map.set(s.metric, { id: s.id, metric: s.metric, enabled: s.enabled, severity: s.severity, lastValue: s.last_value, lastAt: s.last_at });
    }
    return {
      id: d.id, orgId: d.org_id, roomId: d.room_id, name: d.name, topicBase: d.topic_base,
      aliases: (must(aliases, 'aliases load') ?? []).map((a: { topic_base: string }) => a.topic_base),
      offlineAfterS: d.offline_after_s, connection: d.connection, health: d.health, sensors: map, loadedAt: Date.now()
    };
  },

  async createSensor(orgId, deviceId, metric) {
    const res = await db().from('sensors').upsert({ org_id: orgId, device_id: deviceId, metric }, { onConflict: 'device_id,metric' })
      .select('id, metric, enabled, severity, last_value, last_at').single();
    const s = must(res, 'sensor create');
    return { id: s.id, metric: s.metric, enabled: s.enabled, severity: s.severity, lastValue: s.last_value, lastAt: s.last_at };
  },

  async insertTelemetry(rows) {
    if (rows.length) must(await db().from('telemetry').insert(rows), 'telemetry insert');
  },
  async updateSensor(id, patch) {
    must(await db().from('sensors').update(patch).eq('id', id), 'sensor update');
  },
  async updateDevice(id, patch) {
    must(await db().from('devices').update(patch).eq('id', id), 'device update');
  },
  async insertEvents(rows) {
    if (!rows.length) return;
    // Bulk inserts send NULL (not the column default) for keys missing from some rows, so make every row complete.
    const now = new Date().toISOString();
    const full = rows.map(r => ({ org_id: r.org_id, device_id: r.device_id, type: r.type, severity: r.severity ?? 'info',
      message: r.message ?? null, data: r.data ?? {}, occurred_at: r.occurred_at ?? now }));
    must(await db().from('device_events').insert(full), 'event insert');
  },
  async rulesForOrg(orgId) {
    return must(await db().from('alert_rules')
      .select('sensor_id, enabled, warn_high, crit_high, warn_low, crit_low, hysteresis, bool_severity, max_delta_per_min, cooldown_s, notify')
      .eq('org_id', orgId), 'rules load') ?? [];
  },
  async openIncidents() {
    return must(await db().from('incidents').select('*').neq('status', 'resolved'), 'incidents load') ?? [];
  },
  async insertIncident(row) {
    const res = await db().from('incidents').insert(row).select('*').single();
    if (res.error?.code === '23505') return null; // another writer opened it first (unique open-incident index)
    return must(res, 'incident insert');
  },
  async findOpenIncident(deviceId, sensorId, kind) {
    let q = db().from('incidents').select('*').eq('device_id', deviceId).eq('kind', kind).neq('status', 'resolved');
    q = sensorId ? q.eq('sensor_id', sensorId) : q.is('sensor_id', null);
    return must(await q.maybeSingle(), 'incident lookup');
  },
  async updateIncident(id, patch) {
    const data = must(await db().from('incidents').update(patch).eq('id', id).neq('status', 'resolved').select('id'), 'incident update');
    return Array.isArray(data) && data.length > 0;
  },
  async onlineDevices() {
    return must(await db().from('devices').select('id, last_seen_at').eq('connection', 'online'), 'online devices') ?? [];
  }
};
