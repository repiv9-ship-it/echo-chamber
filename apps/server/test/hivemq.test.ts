/**
 * Shared-broker mode (MQTT_MODE=hivemq): an open Aedes broker on a random port stands in for broker.hivemq.com
 * (no authentication at all, like the public broker). The real HiveMqBridge connects to it; a "device" publishes
 * signed messages and an "attacker" publishes unsigned, forged, stale, replayed and cross-device messages.
 */
import { Aedes } from 'aedes';
import { createServer, type Server } from 'node:net';
import mqtt, { type MqttClient } from 'mqtt';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeStore, silentLog } from './fake-store.ts';

const PORT = 19830 + Math.floor(Math.random() * 1000);
const MASTER = 'a'.repeat(64);
process.env.MQTT_MODE = 'hivemq';
process.env.MQTT_EXTERNAL_HOST = '127.0.0.1';
process.env.MQTT_EXTERNAL_PORT = String(PORT);
process.env.MQTT_EXTERNAL_TLS = 'false';
process.env.DEVICE_SIGNING_KEY = MASTER;
process.env.MQTT_ACCEPT_UNSIGNED = 'false'; // signed-only by default; one test below switches it on

const { HiveMqBridge } = await import('../src/hivemq.ts');
const { AlertEngine } = await import('../src/engine.ts');
const { Ingest } = await import('../src/ingest.ts');
const { config } = await import('../src/config.ts');
const { deriveDeviceKey, signBody, splitSigned, verifySigned, ReplayGuard } = await import('../src/signing.ts');

const store = new FakeStore();
const engine = new AlertEngine(store, silentLog);
const ingest = new Ingest(store, engine, silentLog);
const bridge = new HiveMqBridge(store, ingest, silentLog);
let aedes: Aedes, server: Server, client: MqttClient;
let devA: string, devB: string, keyA: string, keyB: string;
const BASE_A = 'echo/lab/server-room/rack-a', BASE_B = 'echo/other/r1/dev1';

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const now = () => Math.floor(Date.now() / 1000);
const pub = (topic: string, payload: string) => new Promise<void>(r => client.publish(topic, payload, { qos: 1 }, () => r()));
const valuesOf = (id: string) => store.telemetry.filter(t => t.device_id === id).map(t => t.value);

beforeAll(async () => {
  aedes = await Aedes.createBroker();
  server = createServer(aedes.handle as any);
  await new Promise<void>(r => server.listen(PORT, r));
  devA = store.addDevice({ topicBase: BASE_A, secretHash: 'hash-a', aliases: ['echo/lab/old-room/rack-a'] });
  devB = store.addDevice({ topicBase: BASE_B, secretHash: 'hash-b', orgId: 'org2' });
  store.addSensor(devA, 'temp');
  store.addSensor(devB, 'temp');
  keyA = deriveDeviceKey(MASTER, devA, 'hash-a');
  keyB = deriveDeviceKey(MASTER, devB, 'hash-b');
  ingest.start();
  await bridge.start();
  client = await new Promise<MqttClient>((resolve, reject) => {
    const c = mqtt.connect(`mqtt://127.0.0.1:${PORT}`, { clientId: 'anyone', reconnectPeriod: 0 });
    c.once('connect', () => resolve(c));
    c.once('error', reject);
  });
});

afterAll(async () => {
  client?.end(true);
  await bridge.stop();
  await ingest.stop();
  await new Promise<void>(r => aedes.close(() => r()));
  await new Promise<void>(r => server.close(() => r()));
});

describe('signing primitives', () => {
  it('round-trips and detects tampering', () => {
    const topic = `${BASE_A}/temp`;
    const signed = signBody(keyA, topic, `{"t":${now()},"v":23.5}`);
    expect(verifySigned(keyA, topic, signed)).toMatchObject({ ok: true, body: `{"t":${now()},"v":23.5}` });
    expect(verifySigned(keyA, topic, signed.replace('23.5', '99.9'))).toMatchObject({ ok: false, reason: 'bad signature' });
    expect(verifySigned(keyA, `${BASE_B}/temp`, signed)).toMatchObject({ ok: false, reason: 'bad signature' }); // bound to the topic
    expect(verifySigned(keyB, topic, signed)).toMatchObject({ ok: false, reason: 'bad signature' });
    expect(verifySigned(keyA, topic, '{"v":23.5}')).toMatchObject({ ok: false, reason: 'unsigned' });
    expect(verifySigned(keyA, topic, signBody(keyA, topic, `{"t":${now() - 600},"v":1}`))).toMatchObject({ ok: false, reason: 'stale or future timestamp' });
    expect(verifySigned(keyA, topic, signBody(keyA, topic, '{"v":1}'))).toMatchObject({ ok: false, reason: 'missing timestamp "t"' });
  });
  it('derives a different key after the device secret is rotated', () => {
    expect(deriveDeviceKey(MASTER, devA, 'hash-a2')).not.toBe(keyA);
    expect(keyA).toMatch(/^[0-9a-f]{64}$/);
  });
  it('replay guard accepts a signature once', () => {
    const g = new ReplayGuard();
    expect(g.accept('x')).toBe(true);
    expect(g.accept('x')).toBe(false);
  });
});

describe('HiveMQ bridge over an open broker', () => {
  it('accepts a correctly signed reading and stores it for the right device', async () => {
    await pub(`${BASE_A}/temp`, signBody(keyA, `${BASE_A}/temp`, `{"t":${now()},"v":24.2}`));
    await wait(300);
    await ingest.flush();
    expect(valuesOf(devA)).toEqual([24.2]);
  });

  it('rejects unsigned, forged, stale, replayed and cross-device messages', async () => {
    const topic = `${BASE_A}/temp`;
    const good = signBody(keyA, topic, `{"t":${now()},"v":25.1}`);
    await pub(topic, good);
    await pub(topic, good);                                                          // replay
    await pub(topic, '{"v":80}');                                                    // unsigned (spoof attempt)
    await pub(topic, signBody('b'.repeat(64), topic, `{"t":${now()},"v":81}`));      // wrong key
    await pub(topic, signBody(keyA, topic, `{"t":${now() - 3600},"v":82}`));         // stale
    await pub(topic, signBody(keyB, topic, `{"t":${now()},"v":83}`));                // device B's key on device A's topic
    await pub(`${BASE_B}/temp`, signBody(keyA, `${BASE_A}/temp`, `{"t":${now()},"v":84}`)); // A's message moved to B's topic
    await pub('echo/stranger/x/y/temp', '{"v":1}');                                  // unrelated traffic: ignored
    await wait(400);
    await ingest.flush();
    expect(valuesOf(devA)).toEqual([24.2, 25.1]);
    expect(valuesOf(devB)).toEqual([]);
    expect(bridge.stats.rejected).toBeGreaterThanOrEqual(6);
    expect(bridge.stats.unknownTopic).toBeGreaterThanOrEqual(1);
    expect(store.events.some(e => e.device_id === devA && e.type === 'invalid_payload')).toBe(true);
  });

  it('sends a signed config message to a device still on a retired topic base', async () => {
    const old = 'echo/lab/old-room/rack-a';
    const got = new Promise<string>(resolve => {
      client.subscribe(`${old}/config`, { qos: 1 }, () => void pub(`${old}/temp`, signBody(keyA, `${old}/temp`, `{"t":${now()},"v":24.9}`)));
      client.on('message', (t, p) => { if (t === `${old}/config`) resolve(p.toString()); });
    });
    const msg = await got;
    const v = verifySigned(keyA, `${old}/config`, msg);
    expect(v.ok).toBe(true);
    expect(JSON.parse(splitSigned(msg)!.body).topic_base).toBe(BASE_A);
    await wait(200);
    await ingest.flush();
    expect(valuesOf(devA)).toContain(24.9);
  });

  it('with MQTT_ACCEPT_UNSIGNED, accepts the reference sketch JSON but still refuses a forged signature', async () => {
    store.addSensor(devA, 'humidity');
    config.mqtt.acceptUnsigned = true;
    try {
      const topic = `${BASE_A}/telemetry`;
      await pub(topic, '{"ts":"uptime+5000ms","device":"rack-a","temp":26.5,"hum":41.0,"door":"closed","motion":false,"level":"normal","queued":0,"dropped":0}');
      await pub(topic, signBody('c'.repeat(64), topic, `{"t":${now()},"temp":90}`)); // signed with a wrong key: still rejected
      await wait(400);
      await ingest.flush();
      expect(valuesOf(devA)).toContain(26.5);
      expect(valuesOf(devA)).not.toContain(90);
      expect(bridge.stats.unsigned).toBeGreaterThanOrEqual(1);
    } finally {
      config.mqtt.acceptUnsigned = false;
    }
  });

  it('sends signed commands, and ignores commands and entries that others or devices write', async () => {
    const topic = `${BASE_A}/cmd`, before = store.events.length;
    const got = new Promise<string>(resolve => { client.on('message', (t, p) => { if (t === topic) resolve(p.toString()); }); });
    await new Promise<void>(r => client.subscribe(topic, { qos: 1 }, () => r()));
    await bridge.sendCommand(BASE_A, { id: 'c1', output: 'led', on: true }, devA);
    const msg = await got;
    expect(verifySigned(keyA, topic, msg)).toMatchObject({ ok: true });
    expect(JSON.parse(msg)).toMatchObject({ id: 'c1', output: 'led', on: true });
    const ev = `${BASE_A}/events`;
    await pub(ev, signBody(keyA, ev, `{"t":${now()},"type":"badge_in","detail":"fake","person":"Sara","room_id":"room1"}`));
    await pub(ev, signBody(keyA, ev, `{"t":${now()},"type":"command_done","detail":"ok","command":"c1"}`));
    await wait(300);
    await ingest.flush();
    const types = store.events.slice(before).map(e => e.type);
    expect(types).toContain('command_done'); expect(types).toContain('device_badge_in'); expect(types).not.toContain('badge_in');
    expect(bridge.outageSince(Date.now() - 1000)).toBe(false);
  });
});

describe('several servers on one broker', () => {
  it('a waiting server records nothing, and can still send commands without a permanent connection', async () => {
    const other = new HiveMqBridge(store, ingest, silentLog, { listen: false, connectToSend: true });
    const cmd = `${BASE_A}/cmd`, got = new Promise<string>(r => client.once('message', (_t, p) => r(p.toString())));
    await new Promise<void>(r => client.subscribe(cmd, () => r()));
    await other.sendCommand(BASE_A, { id: 'c9', output: 'led', on: false }, devA);
    expect(JSON.parse(await got)).toMatchObject({ id: 'c9', on: false });
    await other.start();
    await pub(`${BASE_A}/temp`, signBody(keyA, `${BASE_A}/temp`, `{"value":21,"t":${now()}}`));
    await wait(200);
    expect(other.stats.received).toBe(0);
    await other.listen(true, 60_000);
    expect(other.outageSince(Date.now() - 1000)).toBe(true); // nobody listened for a minute: silence proves nothing
    await other.stop();
  });
});
