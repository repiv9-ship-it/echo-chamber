/**
 * MQTT → database pipeline. Input is already authenticated and authorized by the broker:
 * `device` comes from the client's credentials, never from the topic.
 */
import { BADGE_EVENT_TYPES, parseEventPayload, parseMetricPayload, parseStatusPayload, parseTelemetryBundle, sensorType, type ParsedReading } from '@echo/shared';
import type { AccessControl } from './access.ts';
import type { AlertEngine, EngineLog } from './engine.ts';
import type { DeviceCtx, EventRow, Store, TelemetryRow } from './store.ts';

const FLUSH_MS = 1000;
const MAX_BUFFER = 20_000;
const SEEN_WRITE_MS = 5000;
const INVALID_LOG_MS = 60_000;

export class Ingest {
  private buffer: TelemetryRow[] = [];
  private events: EventRow[] = [];
  private seenWritten = new Map<string, number>();
  private invalidLogged = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private flushing = false;
  stats = { accepted: 0, rejected: 0, flushed: 0, flushErrors: 0, dropped: 0 };

  /** Badge reader handling; when unset, `badge_scan` events are stored as they are. */
  access?: AccessControl;
  /** Called (never awaited) for every badge scan, after it was matched to a person: used to spot incidents. */
  onBadge?: (device: DeviceCtx, event: EventRow) => void;

  constructor(private store: Store, private engine: AlertEngine, private log: EngineLog) {}

  start() { this.timer = setInterval(() => void this.flush(), FLUSH_MS); }
  async stop() { if (this.timer) clearInterval(this.timer); await this.flush(); }

  async handle(device: DeviceCtx, channel: string, payload: string, receivedAt = new Date()) {
    if (channel === 'status') return this.onStatus(device, payload, receivedAt);
    if (channel === 'events') return this.onEvent(device, payload, receivedAt);
    if (channel === 'config' || channel === 'cmd') return; // device → server config messages are not used

    let readings: ParsedReading[] = [];
    if (channel === 'telemetry') {
      const r = parseTelemetryBundle(payload, receivedAt);
      if (!r.ok) return this.invalid(device, channel, r.error);
      readings = r.value.readings;
      for (const e of r.value.rejected) this.invalid(device, channel, e);
    } else {
      const r = parseMetricPayload(channel, payload, receivedAt);
      if (!r.ok) return this.invalid(device, channel, r.error);
      readings = [r.value];
    }
    if (!readings.length) return;

    await this.touch(device, receivedAt);
    await this.applyReadings(device, readings, receivedAt);
  }

  private async applyReadings(device: DeviceCtx, readings: ParsedReading[], receivedAt: Date) {
    for (const rd of readings) {
      let sensor = device.sensors.get(rd.metric);
      if (!sensor) {
        // A registry metric the device was not configured for: register it (it is the device's own data).
        sensor = await this.store.createSensor(device.orgId, device.id, rd.metric);
        device.sensors.set(rd.metric, sensor);
        this.events.push({ org_id: device.orgId, device_id: device.id, type: 'sensor_discovered', severity: 'info',
          message: `New sensor "${sensorType(rd.metric)?.label ?? rd.metric}" registered from telemetry` });
      }
      if (!sensor.enabled) continue;
      const at = (rd.recordedAt ?? receivedAt);
      if (this.buffer.length >= MAX_BUFFER) { this.buffer.shift(); this.stats.dropped++; }
      this.buffer.push({ org_id: device.orgId, device_id: device.id, sensor_id: sensor.id, value: rd.value, recorded_at: at.toISOString() });
      sensor.lastValue = rd.value;
      sensor.lastAt = at.toISOString();
      this.stats.accepted++;
      try {
        await this.store.updateSensor(sensor.id, { last_value: rd.value, last_at: sensor.lastAt });
        await this.engine.onReading(device, sensor, rd.value, at.getTime());
      } catch (err) {
        this.log.error({ err, device: device.id }, 'reading post-processing failed');
      }
    }
  }

  /** Marks the device as communicating; writes last_seen at most every few seconds. */
  private async touch(device: DeviceCtx, at: Date) {
    this.engine.markSeen(device, at.getTime());
    if (device.connection !== 'online') {
      const wasOffline = device.connection === 'offline';
      device.connection = 'online';
      await this.store.updateDevice(device.id, { connection: 'online', last_seen_at: at.toISOString(), last_connected_at: at.toISOString() });
      this.seenWritten.set(device.id, at.getTime());
      this.events.push({ org_id: device.orgId, device_id: device.id, type: 'online', severity: 'info',
        message: wasOffline ? 'Device is sending data again' : 'First data received from device' });
      await this.engine.onOnline(device);
      return;
    }
    const last = this.seenWritten.get(device.id) ?? 0;
    if (at.getTime() - last >= SEEN_WRITE_MS) {
      this.seenWritten.set(device.id, at.getTime());
      await this.store.updateDevice(device.id, { last_seen_at: at.toISOString() });
    }
  }

  private async onStatus(device: DeviceCtx, payload: string, at: Date) {
    const state = parseStatusPayload(payload);
    if (!state) return this.invalid(device, 'status', 'status must be "online" or "offline"');
    if (state === 'online') return this.touch(device, at);
    // Explicit offline (graceful shutdown or the broker publishing the LWT)
    await this.markDisconnected(device, 'Device reported offline status');
  }

  async markDisconnected(device: DeviceCtx, message: string) {
    if (device.connection === 'offline') return; // already recorded (e.g. offline status followed by session close)
    this.events.push({ org_id: device.orgId, device_id: device.id, type: 'disconnected', severity: 'info', message });
    if (device.connection === 'online') {
      device.connection = 'offline';
      await this.store.updateDevice(device.id, { connection: 'offline' });
    }
  }

  markConnected(device: DeviceCtx) {
    this.events.push({ org_id: device.orgId, device_id: device.id, type: 'mqtt_connected', severity: 'info', message: 'MQTT session established' });
  }

  private async onEvent(device: DeviceCtx, payload: string, at: Date) {
    const r = parseEventPayload(payload);
    if (!r.ok) return this.invalid(device, 'events', r.error);
    await this.touch(device, at);
    if (r.value.type === 'badge_scan' && this.access) {
      // The firmware sends the card UID as "uid" (or as the event detail).
      const res = await this.access.onScan(device, r.value.data.uid ?? r.value.message, at).catch(err => { this.log.error({ err }, 'badge scan failed'); return null; });
      if (res) {
        this.events.push(res.event);
        try { this.onBadge?.(device, res.event); } catch (err) { this.log.error({ err }, 'badge hook failed'); }
        if (res.alert) await this.engine.afterHoursOccupancy(device, res.alert === 'clear' ? null : res.alert).catch(err => this.log.error({ err }, 'after-hours alert failed'));
        return;
      }
      return this.invalid(device, 'events', 'badge_scan without a valid card UID');
    }
    // Only the server decides who entered: a device cannot write entries itself.
    const type = (BADGE_EVENT_TYPES as readonly string[]).includes(r.value.type) ? `device_${r.value.type}` : r.value.type;
    this.events.push({ org_id: device.orgId, device_id: device.id, type, severity: r.value.severity,
      message: r.value.message, data: r.value.data });
    // A door event is the moment the door moved: apply it now instead of waiting for the next telemetry bundle.
    const door = r.value.type === 'door_opened' ? 1 : r.value.type === 'door_closed' ? 0 : null;
    if (door !== null && device.sensors.has('door')) await this.applyReadings(device, [{ metric: 'door', value: door, recordedAt: at } as ParsedReading], at);
  }

  /** A message the transport layer refused (e.g. bad signature on a shared broker); recorded at most once a minute. */
  rejectMessage(device: DeviceCtx, channel: string, reason: string) { this.invalid(device, channel, reason); }

  private invalid(device: DeviceCtx, channel: string, error: string) {
    this.stats.rejected++;
    const k = `${device.id}|${channel}`;
    const now = Date.now();
    if (now - (this.invalidLogged.get(k) ?? 0) < INVALID_LOG_MS) return;
    this.invalidLogged.set(k, now);
    this.events.push({ org_id: device.orgId, device_id: device.id, type: 'invalid_payload', severity: 'warning',
      message: `Rejected payload on "${channel}": ${error}`.slice(0, 500) });
  }

  async flush() {
    if (this.flushing) return;
    this.flushing = true;
    const rows = this.buffer.splice(0, 1000);
    const events = this.events.splice(0, 500);
    try {
      if (rows.length) { await this.store.insertTelemetry(rows); this.stats.flushed += rows.length; }
    } catch (err) {
      this.stats.flushErrors++;
      if (isPermanent(err)) {
        this.stats.dropped += rows.length;
        this.log.error({ err, rows: rows.length }, 'telemetry batch rejected by the database; dropped');
        rows.length = 0;
      }
      this.buffer.unshift(...rows); // transient errors: keep and retry on the next tick
      this.log.error({ err, rows: rows.length }, 'telemetry flush failed; will retry');
    }
    try {
      if (events.length) await this.store.insertEvents(events);
    } catch (err) {
      if (isPermanent(err)) {
        // A data error will fail on every retry and would block all later events: drop this batch and say so.
        this.stats.dropped += events.length;
        this.log.error({ err, events: events.length }, 'event batch rejected by the database; dropped');
      } else {
        this.events.unshift(...events);
        this.log.error({ err }, 'event flush failed; will retry');
      }
    } finally {
      this.flushing = false;
    }
  }
}

/** Postgres data/constraint errors (classes 22 and 23) will never succeed on retry; network/5xx errors might. */
function isPermanent(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  return typeof code === 'string' && /^2[23]/.test(code);
}
