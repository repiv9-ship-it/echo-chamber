/**
 * Deterministic alert engine.
 *  - threshold incidents (per sensor, with hysteresis, escalation and de-duplication)
 *  - rate-of-change incidents
 *  - offline incidents (device silent longer than its offline_after_s)
 * An incident stays open while its condition persists. When the condition clears, the incident gets
 * condition_cleared_at; if it doesn't recur within the rule's cooldown it is auto-resolved. If it
 * recurs, the same incident is reused (occurrences + 1) instead of opening a duplicate.
 */
import { describeBreach, describeSchedule, evaluateReading, maxSeverity, parseSchedule, sensorType, withinSchedule, type Severity } from '@echo/shared';
import type { DeviceCtx, IncidentRow, RuleRow, SensorCtx, Store } from './store.ts';

const RULE_TTL_MS = 15_000;
const OFFLINE_COOLDOWN_S = 30;
/** Once a condition is back to normal its alert closes within this time at most (the rule's cooldown can make it shorter). */
const MAX_AUTO_RESOLVE_S = 60;
const AFTER_HOURS = 'device_event'; // incident kind used for "door opened outside access hours"
const RATE_WINDOW_MS = 10 * 60_000;
const TOUCH_INTERVAL_MS = 30_000;

type Key = string;
const key = (deviceId: string, sensorId: string | null, kind: string): Key => `${deviceId}|${sensorId ?? '-'}|${kind}`;

export interface EngineLog { warn(obj: unknown, msg?: string): void; error(obj: unknown, msg?: string): void }

export class AlertEngine {
  private rules = new Map<string, { at: number; bySensor: Map<string, RuleRow> }>();
  private open = new Map<Key, IncidentRow & { touchedAt: number }>();
  private prev = new Map<string, { value: number; at: number }>();
  /** `at`: silence is counted from here. `real`: time of the last message, when the platform itself was away since. */
  private lastSeen = new Map<string, { at: number; device: DeviceCtx; real?: number }>();
  private offlineSince = new Map<string, number>();

  /** Called (never awaited) when an incident opens as critical, or escalates or recurs as critical: used for phone push. */
  onCritical?: (inc: Pick<IncidentRow, 'id' | 'org_id' | 'device_id' | 'room_id'> & { title: string; detail: string }) => void;

  /** Called (never awaited) once when a device stops answering, with the time of its last message. */
  onLost?: (device: DeviceCtx, lastSeenAt: number) => void;

  constructor(private store: Store, private log: EngineLog, private now: () => number = Date.now) {}

  private critical(inc: Pick<IncidentRow, 'id' | 'org_id' | 'device_id' | 'room_id'>, title: string, detail: string) {
    try { this.onCritical?.({ id: inc.id, org_id: inc.org_id, device_id: inc.device_id, room_id: inc.room_id, title, detail }); }
    catch (err) { this.log.error({ err }, 'critical alert hook failed'); }
  }

  /** Reads the open incidents. Called again when this server takes over from another one, so nothing old may stay. */
  async start() {
    for (const m of [this.rules, this.open, this.prev, this.lastSeen, this.offlineSince]) m.clear();
    for (const inc of await this.store.openIncidents()) this.open.set(key(inc.device_id, inc.sensor_id, inc.kind), { ...inc, touchedAt: this.now() });
  }

  invalidateRules(orgId: string) { this.rules.delete(orgId); }

  private async ruleFor(orgId: string, sensorId: string): Promise<RuleRow | undefined> {
    let entry = this.rules.get(orgId);
    if (!entry || this.now() - entry.at > RULE_TTL_MS) {
      const rows = await this.store.rulesForOrg(orgId);
      entry = { at: this.now(), bySensor: new Map(rows.map(r => [r.sensor_id, r])) };
      this.rules.set(orgId, entry);
    }
    return entry.bySensor.get(sensorId);
  }

  /** Called for every accepted reading. Returns the sensor's new severity. */
  async onReading(device: DeviceCtx, sensor: SensorCtx, value: number, at: number): Promise<Severity> {
    this.markSeen(device, at);
    const rule = await this.ruleFor(device.orgId, sensor.id);
    const isBool = sensorType(sensor.metric)?.kind === 'boolean';
    const unit = sensorType(sensor.metric)?.unit ?? '';
    const label = sensorType(sensor.metric)?.label ?? sensor.metric;

    let sev: Severity = 'normal';
    if (rule?.enabled) sev = evaluateReading(rule, value, sensor.severity, isBool);
    const detail = rule?.enabled ? describeBreach(rule, value, sev, unit) : '';
    await this.condition(device, sensor.id, 'threshold', sev, value,
      `${label} ${sev} on ${device.name}`, detail, isLowBreach(rule, value));

    // access hours: a door open outside the room's access schedule
    if (sensor.metric === 'door') {
      const sched = parseSchedule(rule?.notify?.schedule);
      const outside = Boolean(sched?.enabled && value >= 1 && !withinSchedule(sched, new Date(at)));
      await this.condition(device, sensor.id, AFTER_HOURS, outside ? sched!.severity : 'normal', value,
        `Door opened outside access hours on ${device.name}`, sched ? `${describeSchedule(sched)}. Opened at ${new Date(at).toISOString()}` : '');
    }

    // rate of change
    const p = this.prev.get(sensor.id);
    this.prev.set(sensor.id, { value, at });
    if (rule?.enabled && rule.max_delta_per_min && !isBool && p && at > p.at && at - p.at <= RATE_WINDOW_MS) {
      const perMin = Math.abs(value - p.value) / ((at - p.at) / 60_000);
      const rsev: Severity = perMin > rule.max_delta_per_min ? 'warning' : 'normal';
      await this.condition(device, sensor.id, 'rate_of_change', rsev, value,
        `${label} changing fast on ${device.name}`,
        `Changed ${perMin.toFixed(2)}${unit ? ' ' + unit : ''}/min (limit ${rule.max_delta_per_min})`);
    }

    if (sev !== sensor.severity) {
      sensor.severity = sev;
      await this.store.updateSensor(sensor.id, { severity: sev });
      await this.refreshHealth(device);
    }
    return sev;
  }

  private async refreshHealth(device: DeviceCtx) {
    let h: Severity = 'normal';
    for (const s of device.sensors.values()) if (s.enabled) h = maxSeverity(h, s.severity);
    if (h !== device.health) {
      device.health = h;
      await this.store.updateDevice(device.id, { health: h });
    }
  }

  markSeen(device: DeviceCtx, at: number) {
    this.lastSeen.set(device.id, { at, device });
  }

  /** Badge reader: the room is (or no longer is) occupied outside its access hours. One alert per reader device. */
  async afterHoursOccupancy(device: DeviceCtx, alert: { severity: Severity; title: string; detail: string } | null) {
    await this.condition(device, null, AFTER_HOURS, alert?.severity ?? 'normal', null, alert?.title ?? '', alert?.detail ?? '');
  }

  /** Device produced data again after being offline. */
  async onOnline(device: DeviceCtx) {
    this.markSeen(device, this.now());
    this.offlineSince.delete(device.id);
    await this.condition(device, null, 'offline', 'normal', null, '', '');
  }

  /** Called by the server with devices that were `online` at startup, so outages during downtime are detected. */
  seedOnline(devices: { device: DeviceCtx; lastSeen: number }[], from = 0) {
    // `from`: nobody was listening before this, so a device gets its normal time to answer from then on.
    for (const d of devices) this.lastSeen.set(d.device.id, { at: Math.max(d.lastSeen, from), device: d.device, real: d.lastSeen });
  }

  forget(deviceId: string) {
    this.lastSeen.delete(deviceId);
    this.offlineSince.delete(deviceId);
    for (const [k, inc] of this.open) if (inc.device_id === deviceId) this.open.delete(k);
  }

  /** Periodic: offline detection and auto-resolution after cooldown. */
  async tick() {
    const now = this.now();
    for (const [id, { at, device, real }] of this.lastSeen) {
      try { await this.checkOffline(id, at, device, now, real ?? at); }
      catch (err) {
        // One device must not stop the check of all the others. A foreign-key error means it was deleted meanwhile.
        if ((err as { code?: string }).code === '23503') this.forget(id);
        else this.log.error({ err, device: id }, 'offline check failed');
      }
    }

    for (const [k, inc] of this.open) {
      if (!inc.condition_cleared_at) continue;
      const cooldown = await this.cooldownFor(inc);
      if (now - Date.parse(inc.condition_cleared_at) < cooldown * 1000) continue;
      this.open.delete(k);
      await this.store.updateIncident(inc.id, {
        status: 'resolved', resolved_at: new Date(now).toISOString(),
        resolution_note: `Condition returned to normal; auto-resolved after ${cooldown} s without recurrence.`
      });
    }
  }

  private async checkOffline(id: string, at: number, device: DeviceCtx, now: number, real: number) {
    const silentS = (now - at) / 1000;
    if (silentS < device.offlineAfterS) return;
    if (!this.offlineSince.has(id)) {
      this.offlineSince.set(id, now);
      device.connection = 'offline';
      await this.store.updateDevice(id, { connection: 'offline' });
      await this.store.insertEvents([{ org_id: device.orgId, device_id: id, type: 'offline_timeout', severity: 'warning',
        message: `No data for ${Math.round((now - real) / 1000)} s (limit ${device.offlineAfterS} s)` }]);
      try { this.onLost?.(device, real); } catch (err) { this.log.error({ err }, 'device lost hook failed'); }
    }
    const sev: Severity = silentS >= device.offlineAfterS * 5 ? 'critical' : 'warning';
    await this.condition(device, null, 'offline', sev, null, `${device.name} offline`,
      `No data received since ${new Date(real).toISOString()}`);
  }

  private async cooldownFor(inc: IncidentRow): Promise<number> {
    if (inc.kind === 'offline' || !inc.sensor_id) return OFFLINE_COOLDOWN_S;
    if (inc.kind === AFTER_HOURS) return 0;
    return Math.min(MAX_AUTO_RESOLVE_S, (await this.ruleFor(inc.org_id, inc.sensor_id))?.cooldown_s ?? MAX_AUTO_RESOLVE_S);
  }

  /** Core state machine for one (device, sensor, kind) condition. */
  private async condition(device: DeviceCtx, sensorId: string | null, kind: string, sev: Severity, value: number | null,
                          title: string, detail: string, low = false) {
    const k = key(device.id, sensorId, kind);
    const cur = this.open.get(k);
    const nowIso = new Date(this.now()).toISOString();

    if (sev === 'normal') {
      if (cur && !cur.condition_cleared_at) {
        cur.condition_cleared_at = nowIso;
        if (!(await this.store.updateIncident(cur.id, { condition_cleared_at: nowIso, last_value: value ?? cur.last_value, last_seen_at: nowIso }))) this.open.delete(k);
      }
      return;
    }

    if (cur) {
      const recurred = Boolean(cur.condition_cleared_at);
      const escalated = sev !== cur.severity;
      const peakValue = value === null || cur.peak_value === null ? value ?? cur.peak_value : low ? Math.min(cur.peak_value, value) : Math.max(cur.peak_value, value);
      const due = this.now() - cur.touchedAt >= TOUCH_INTERVAL_MS;
      // Between throttled writes keep the running peak in memory, so a spike that falls back before the next write is not lost.
      if (!recurred && !escalated && !due) { cur.last_value = value; cur.peak_value = peakValue; return; }
      const patch: Record<string, unknown> = {
        severity: sev, peak_severity: maxSeverity(cur.peak_severity, sev), last_value: value, peak_value: peakValue,
        last_seen_at: nowIso, condition_cleared_at: null, occurrences: cur.occurrences + (recurred ? 1 : 0)
      };
      if (escalated || recurred) { patch.title = title; patch.detail = detail; }
      if (await this.store.updateIncident(cur.id, patch)) {
        Object.assign(cur, patch, { touchedAt: this.now() });
        if (sev === 'critical' && (escalated || recurred)) this.critical(cur, title, detail);
        return;
      }
      this.open.delete(k); // resolved by a user while the condition persists: open a fresh incident below
    }

    let inc = await this.store.insertIncident({
      org_id: device.orgId, device_id: device.id, sensor_id: sensorId, room_id: device.roomId, kind,
      severity: sev, peak_severity: sev, title, detail, first_value: value, last_value: value, peak_value: value
    });
    inc ??= await this.store.findOpenIncident(device.id, sensorId, kind); // lost an insert race
    if (inc) {
      const isNew = !this.open.has(k);
      this.open.set(k, { ...inc, touchedAt: this.now() });
      if (isNew && sev === 'critical') this.critical(inc, title, detail);
    } else this.log.error({ device: device.id, kind }, 'incident could not be opened');
  }
}

function isLowBreach(rule: RuleRow | undefined, value: number): boolean {
  if (!rule) return false;
  const lows = [rule.warn_low, rule.crit_low].filter((v): v is number => v !== null);
  return lows.length > 0 && value <= Math.max(...lows) + rule.hysteresis;
}
