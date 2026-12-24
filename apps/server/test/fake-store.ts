import { randomUUID } from 'node:crypto';
import type { DeviceCtx, EventRow, IncidentRow, RuleRow, SensorCtx, Store, TelemetryRow } from '../src/store.ts';

/** In-memory Store with the same semantics the database enforces (unique open incident, resolved guard). */
export class FakeStore implements Store {
  devices = new Map<string, Omit<DeviceCtx, 'sensors' | 'loadedAt'> & { username: string; secretHash: string; patches: Record<string, unknown>[] }>();
  sensors = new Map<string, SensorCtx & { deviceId: string }>();
  rules: RuleRow[] = [];
  incidents: (IncidentRow & { detail?: string })[] = [];
  telemetry: TelemetryRow[] = [];
  events: EventRow[] = [];
  failTelemetry = 0;

  addDevice(d: { id?: string; orgId?: string; name?: string; topicBase: string; username?: string; secretHash?: string; offlineAfterS?: number; aliases?: string[] }) {
    const id = d.id ?? randomUUID();
    this.devices.set(id, { id, orgId: d.orgId ?? 'org1', roomId: 'room1', name: d.name ?? 'Device', topicBase: d.topicBase, aliases: d.aliases ?? [],
      offlineAfterS: d.offlineAfterS ?? 120, connection: 'never_connected', health: 'normal', username: d.username ?? `u_${id}`, secretHash: d.secretHash ?? '', patches: [] });
    return id;
  }
  addSensor(deviceId: string, metric: string) {
    const id = randomUUID();
    this.sensors.set(id, { id, metric, enabled: true, severity: 'normal', lastValue: null, lastAt: null, deviceId });
    return id;
  }

  async deviceByUsername(username: string) {
    const d = [...this.devices.values()].find(x => x.username === username);
    return d ? { id: d.id, secretHash: d.secretHash } : null;
  }
  async deviceByTopicBase(base: string) {
    const d = [...this.devices.values()].find(x => x.topicBase === base || x.aliases.includes(base));
    return d ? { id: d.id, secretHash: d.secretHash } : null;
  }
  async deviceSecretHash(id: string) { return this.devices.get(id)?.secretHash ?? null; }
  async loadDevice(id: string): Promise<DeviceCtx | null> {
    const d = this.devices.get(id);
    if (!d) return null;
    const sensors = new Map<string, SensorCtx>();
    for (const s of this.sensors.values()) if (s.deviceId === id) sensors.set(s.metric, { ...s });
    return { id: d.id, orgId: d.orgId, roomId: d.roomId, name: d.name, topicBase: d.topicBase, aliases: d.aliases, offlineAfterS: d.offlineAfterS,
      connection: d.connection, health: d.health, sensors, loadedAt: Date.now() };
  }
  async createSensor(_org: string, deviceId: string, metric: string) {
    const id = this.addSensor(deviceId, metric);
    const { deviceId: _d, ...s } = this.sensors.get(id)!;
    return s;
  }
  async insertTelemetry(rows: TelemetryRow[]) {
    if (this.failTelemetry > 0) { this.failTelemetry--; throw new Error('db down'); }
    this.telemetry.push(...rows);
  }
  async updateSensor(id: string, patch: any) { Object.assign(this.sensors.get(id) ?? {}, { severity: patch.severity ?? this.sensors.get(id)?.severity }); }
  async updateDevice(id: string, patch: any) { const d = this.devices.get(id); if (d) { d.patches.push(patch); Object.assign(d, patch.connection ? { connection: patch.connection } : {}, patch.health ? { health: patch.health } : {}); } }
  async insertEvents(rows: EventRow[]) { this.events.push(...rows); }
  async rulesForOrg() { return this.rules; }
  async openIncidents() { return this.incidents.filter(i => i.status !== 'resolved'); }
  async insertIncident(row: any) {
    if (this.incidents.some(i => i.status !== 'resolved' && i.device_id === row.device_id && i.sensor_id === row.sensor_id && i.kind === row.kind)) return null;
    const inc = { ...row, id: randomUUID(), status: 'open', occurrences: 1, condition_cleared_at: null, last_seen_at: new Date().toISOString() };
    this.incidents.push(inc);
    return inc;
  }
  async findOpenIncident(deviceId: string, sensorId: string | null, kind: string) {
    return this.incidents.find(i => i.status !== 'resolved' && i.device_id === deviceId && i.sensor_id === sensorId && i.kind === kind) ?? null;
  }
  async updateIncident(id: string, patch: any) {
    const i = this.incidents.find(x => x.id === id && x.status !== 'resolved');
    if (!i) return false;
    Object.assign(i, patch);
    return true;
  }
  async onlineDevices() { return []; }
}

export const silentLog = { warn() {}, error() {}, info() {} };
