import { beforeEach, describe, expect, it } from 'vitest';
import { AlertEngine } from '../src/engine.ts';
import { Ingest } from '../src/ingest.ts';
import { FakeStore, silentLog } from './fake-store.ts';

let store: FakeStore, engine: AlertEngine, ingest: Ingest, clock: number, deviceId: string, sensorId: string;
const rule = (o: object = {}) => ({ sensor_id: sensorId, enabled: true, warn_high: 28, crit_high: 32, warn_low: null, crit_low: null,
  hysteresis: 1, bool_severity: null, max_delta_per_min: null, cooldown_s: 60, ...o });

async function send(channel: string, payload: string) {
  const d = (await store.loadDevice(deviceId))!;
  await ingest.handle(cached ??= d, channel, payload, new Date(clock));
}
let cached: any;

beforeEach(async () => {
  store = new FakeStore();
  clock = Date.parse('2026-12-11T12:00:00Z');
  engine = new AlertEngine(store, silentLog, () => clock);
  ingest = new Ingest(store, engine, silentLog);
  deviceId = store.addDevice({ topicBase: 'echo/a/r1/dev2', name: 'Device 2', offlineAfterS: 3600 });
  sensorId = store.addSensor(deviceId, 'temp');
  store.rules = [rule()];
  cached = undefined;
  await engine.start();
});

describe('alert engine', () => {
  it('opens one incident per ongoing breach and escalates it', async () => {
    await send('temp', '25');
    expect(store.incidents).toHaveLength(0);
    await send('temp', '29');
    await send('temp', '29.5');
    await send('temp', '30');
    expect(store.incidents).toHaveLength(1);
    expect(store.incidents[0]).toMatchObject({ severity: 'warning', status: 'open' });
    await send('temp', '33');
    expect(store.incidents).toHaveLength(1);
    expect(store.incidents[0]).toMatchObject({ severity: 'critical', peak_severity: 'critical', peak_value: 33 });
    expect(store.devices.get(deviceId)!.health).toBe('critical');
  });

  it('keeps a peak reached between throttled incident writes', async () => {
    await send('temp', '33');
    clock += 2_000; await send('temp', '36');   // peak, not written yet (throttled)
    clock += 2_000; await send('temp', '34');
    clock += 31_000; await send('temp', '34.5'); // throttle window elapsed: this write must carry the peak
    expect(store.incidents).toHaveLength(1);
    expect(store.incidents[0]).toMatchObject({ peak_value: 36, last_value: 34.5 });
  });

  it('clears, then auto-resolves after the cooldown', async () => {
    await send('temp', '30');
    await send('temp', '25');
    expect(store.incidents[0].condition_cleared_at).toBeTruthy();
    clock += 30_000; await engine.tick();
    expect(store.incidents[0].status).toBe('open');
    clock += 31_000; await engine.tick();
    expect(store.incidents[0].status).toBe('resolved');
    await send('temp', '30');
    expect(store.incidents).toHaveLength(2); // new incident after resolution
  });

  it('reuses the incident when the breach recurs within the cooldown', async () => {
    await send('temp', '30');
    await send('temp', '25');
    clock += 10_000;
    await send('temp', '30');
    expect(store.incidents).toHaveLength(1);
    expect(store.incidents[0]).toMatchObject({ occurrences: 2, condition_cleared_at: null });
  });

  it('opens a fresh incident if a user resolved it while the breach continues', async () => {
    await send('temp', '30');
    store.incidents[0].status = 'resolved';
    clock += 31_000;
    await send('temp', '30.5');
    expect(store.incidents.filter(i => i.status !== 'resolved')).toHaveLength(1);
    expect(store.incidents).toHaveLength(2);
  });

  it('does nothing without a rule, and ignores disabled rules', async () => {
    store.rules = [];
    engine.invalidateRules('org1');
    await send('temp', '90');
    store.rules = [rule({ enabled: false })];
    engine.invalidateRules('org1');
    await send('temp', '90');
    expect(store.incidents).toHaveLength(0);
  });

  it('detects rate of change', async () => {
    store.rules = [rule({ warn_high: null, crit_high: null, max_delta_per_min: 2 })];
    engine.invalidateRules('org1');
    await send('temp', '20');
    clock += 60_000;
    await send('temp', '25');
    expect(store.incidents.map(i => i.kind)).toEqual(['rate_of_change']);
  });

  it('marks devices offline after silence, escalates, and resolves on return', async () => {
    store.devices.get(deviceId)!.offlineAfterS = 60;
    await send('temp', '22');
    clock += 61_000; await engine.tick();
    const off = store.incidents.find(i => i.kind === 'offline')!;
    expect(off.severity).toBe('warning');
    expect(store.events.some(e => e.type === 'offline_timeout')).toBe(true);
    clock += 300_000; await engine.tick();
    expect(off.severity).toBe('critical');
    await send('temp', '22');
    expect(off.condition_cleared_at).toBeTruthy();
    clock += 30_000; await send('temp', '22');
    clock += 31_000; await engine.tick();
    expect(off.status).toBe('resolved');
  });

  it('keeps checking the other devices when one was deleted while the server runs', async () => {
    const goneId = store.addDevice({ topicBase: 'echo/a/r1/gone', name: 'Gone', offlineAfterS: 60 });
    const gone = (await store.loadDevice(goneId))!;
    store.devices.get(deviceId)!.offlineAfterS = 60;
    engine.markSeen(gone, clock);                       // checked first
    await send('temp', '22');
    store.devices.delete(goneId);
    const insert = store.insertEvents.bind(store);
    let refused = 0;
    store.insertEvents = async rows => {
      if (rows.some(r => r.device_id === goneId)) { refused++; throw Object.assign(new Error('foreign key'), { code: '23503' }); }
      return insert(rows);
    };
    clock += 61_000; await engine.tick();
    clock += 10_000; await engine.tick();
    expect(store.incidents.map(i => i.device_id)).toEqual([deviceId]);
    expect(refused).toBe(1);                            // forgotten, not retried every tick
  });
});

describe('ingest', () => {
  it('stores valid readings, rejects invalid ones and logs it once', async () => {
    await send('temp', '21.5');
    await send('temp', 'garbage');
    await send('temp', '999');
    await send('humidity', '{"v":45}'); // unknown sensor of a known type → auto-registered
    await ingest.flush();
    expect(store.telemetry.map(t => t.value)).toEqual([21.5, 45]);
    expect(store.events.filter(e => e.type === 'invalid_payload')).toHaveLength(1);
    expect(store.events.some(e => e.type === 'sensor_discovered')).toBe(true);
    expect(store.events.some(e => e.type === 'online')).toBe(true);
  });

  it('parses the legacy bundle and events', async () => {
    await send('telemetry', '{"temp":24,"hum":40,"door":"open","motion":false,"level":"normal"}');
    await send('events', '{"type":"door_opened","severity":"info","detail":"x"}');
    await ingest.flush();
    // 4 readings from the bundle + the door reading the door_opened event applies at once
    expect(store.telemetry).toHaveLength(5);
    expect(store.telemetry.at(-1)).toMatchObject({ value: 1 });
    expect(store.events.some(e => e.type === 'door_opened')).toBe(true);
  });

  it('a door_closed event closes the door immediately, without waiting for telemetry', async () => {
    store.addSensor(deviceId, 'door');
    await send('telemetry', '{"temp":24,"door":"open"}');
    await send('events', '{"type":"door_closed","severity":"info"}');
    await ingest.flush();
    expect(store.telemetry.filter(t => t.value === 0)).toHaveLength(1);
  });
});

describe('door access hours', () => {
  // Mon–Fri 08:00–18:00 UTC; 2026-12-11 is a Friday
  const sched = { enabled: true, tz: 'UTC', days: [1, 2, 3, 4, 5], start: '08:00', end: '18:00', severity: 'critical' };
  let doorId: string;
  beforeEach(() => { doorId = store.addSensor(deviceId, 'door'); store.rules = [rule(), { ...rule(), sensor_id: doorId, warn_high: null, crit_high: null, notify: { schedule: sched } }]; });

  it('no alert when the door opens during access hours', async () => {
    await send('door', '1');
    expect(store.incidents.filter(i => i.kind === 'device_event')).toHaveLength(0);
  });
  it('opening outside access hours raises a critical alert that closes itself when the door closes', async () => {
    clock = Date.parse('2026-12-11T22:30:00Z');
    await send('door', '1');
    const inc = store.incidents.find(i => i.kind === 'device_event')!;
    expect(inc.severity).toBe('critical');
    expect(inc.title).toMatch(/outside access hours/);
    await send('door', '0');
    clock += 11_000; await engine.tick();
    expect(inc.status).toBe('resolved');
  });
  it('weekends are outside hours', async () => {
    clock = Date.parse('2026-12-12T10:00:00Z'); // Saturday
    await send('door', '1');
    expect(store.incidents.some(i => i.kind === 'device_event')).toBe(true);
  });

  it('retries telemetry when the database fails', async () => {
    store.failTelemetry = 1;
    await send('temp', '21');
    await ingest.flush();
    expect(store.telemetry).toHaveLength(0);
    expect(ingest.stats.flushErrors).toBe(1);
    await ingest.flush();
    expect(store.telemetry).toHaveLength(1);
  });
});
