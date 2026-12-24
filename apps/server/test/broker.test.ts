/**
 * Integration test: real Aedes broker on a random port and real MQTT clients (mqtt.js) against an in-memory store.
 * Checks authentication, topic ACLs, cross-device isolation, retain rules, config subscriptions and ingest.
 */
import mqtt, { type MqttClient } from 'mqtt';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeStore, silentLog } from './fake-store.ts';

const PORT = 18830 + Math.floor(Math.random() * 1000);
process.env.MQTT_PORT = String(PORT);
process.env.MQTT_ALLOW_PLAINTEXT = 'true';

const { DeviceBroker } = await import('../src/broker.ts');
const { AlertEngine } = await import('../src/engine.ts');
const { Ingest } = await import('../src/ingest.ts');
const { hashSecret } = await import('../src/secrets.ts');

const store = new FakeStore();
const engine = new AlertEngine(store, silentLog);
const ingest = new Ingest(store, engine, silentLog);
const broker = new DeviceBroker(store, ingest, silentLog);
let devA: string, devB: string;

function connect(username: string, password: string): Promise<MqttClient> {
  return new Promise((resolve, reject) => {
    const c = mqtt.connect(`mqtt://127.0.0.1:${PORT}`, { username, password, reconnectPeriod: 0, connectTimeout: 3000, clientId: `t-${Math.random()}` });
    c.once('connect', () => resolve(c));
    c.once('error', err => { c.end(true); reject(err); });
  });
}
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
/** Publishes and resolves true if the broker accepted (PUBACK), false if it dropped the connection. */
function pub(c: MqttClient, topic: string, payload: string, opts: { retain?: boolean } = {}): Promise<void> {
  return new Promise(resolve => c.publish(topic, payload, { qos: 0, ...opts }, () => resolve()));
}

beforeAll(async () => {
  devA = store.addDevice({ topicBase: 'echo/ahmed/r1/dev2', username: 'dev_a', secretHash: await hashSecret('secret-a'), aliases: ['echo/ahmed/r0/dev2'] });
  devB = store.addDevice({ topicBase: 'echo/beta/r1/dev1', username: 'dev_b', secretHash: await hashSecret('secret-b'), orgId: 'org2' });
  store.addSensor(devA, 'temp');
  await engine.start();
  ingest.start();
  await broker.start();
});
afterAll(async () => {
  await Promise.race([broker.stop(), wait(2000)]);
  await ingest.stop();
}, 15_000);

describe('MQTT broker', () => {
  it('rejects anonymous and wrong credentials', async () => {
    await expect(connect('', '')).rejects.toThrow();
    await expect(connect('dev_a', 'wrong')).rejects.toThrow(/Bad username or password|Not authorized/i);
    await expect(connect('nobody', 'x')).rejects.toThrow();
  });

  it('accepts a device on its own topics and stores readings', async () => {
    const c = await connect('dev_a', 'secret-a');
    await pub(c, 'echo/ahmed/r1/dev2/temp', '23.5');
    await pub(c, 'echo/ahmed/r1/dev2/status', '{"state":"online"}', { retain: true });
    await wait(150);
    await ingest.flush();
    expect(store.telemetry.map(t => [t.device_id, t.value])).toEqual([[devA, 23.5]]);
    c.end(true);
  });

  it('accepts publishes on a retired alias (grace period after rename)', async () => {
    const c = await connect('dev_a', 'secret-a');
    await pub(c, 'echo/ahmed/r0/dev2/temp', '24');
    await wait(150); await ingest.flush();
    expect(store.telemetry.at(-1)).toMatchObject({ device_id: devA, value: 24 });
    c.end(true);
  });

  it('refuses publishing into another device or account namespace', async () => {
    const before = store.telemetry.length;
    const a = await connect('dev_a', 'secret-a');
    const closed = new Promise<boolean>(r => { a.once('close', () => r(true)); setTimeout(() => r(false), 1500); });
    await pub(a, 'echo/beta/r1/dev1/temp', '99'); // device B's topic: impersonation attempt
    expect(await closed).toBe(true); // Aedes drops clients whose QoS0 publish is unauthorized
    a.end(true);
    const a2 = await connect('dev_a', 'secret-a');
    await pub(a2, 'echo/ahmed/r1/dev2/config', '{}');
    await pub(a2, 'echo/ahmed/r1/dev2/unknownchan', '1');
    await wait(150); await ingest.flush();
    expect(store.telemetry.length).toBe(before);
    expect(store.telemetry.some(t => t.device_id === devB)).toBe(false);
    a2.end(true);
  });

  it('refuses retained telemetry', async () => {
    const before = store.telemetry.length;
    const a = await connect('dev_a', 'secret-a');
    await pub(a, 'echo/ahmed/r1/dev2/temp', '25', { retain: true });
    await wait(150); await ingest.flush();
    expect(store.telemetry.length).toBe(before);
    a.end(true);
  });

  it('only allows subscribing to the device own config topic and never forwards device data', async () => {
    const a = await connect('dev_a', 'secret-a');
    const granted = await new Promise<number[]>(r => {
      a.on('packetreceive', p => { if (p.cmd === 'suback') r((p as any).granted); });
      a.subscribe(['echo/ahmed/r1/dev2/config', 'echo/#', 'echo/beta/r1/dev1/config'], { qos: 1 }, () => {});
    });
    expect(granted).toEqual([1, 128, 128]);
    const got: string[] = [];
    a.on('message', t => got.push(t));
    const b = await connect('dev_b', 'secret-b');
    await pub(b, 'echo/beta/r1/dev1/temp', '20');
    broker.publishConfig('echo/ahmed/r1/dev2', { topic_base: 'echo/ahmed/r2/dev2' });
    await wait(300);
    expect(got).toEqual(['echo/ahmed/r1/dev2/config']);
    a.end(true); b.end(true);
  });

  it('records connection and disconnection events', async () => {
    const c = await connect('dev_a', 'secret-a');
    c.end(true);
    await wait(200); await ingest.flush();
    const types = store.events.filter(e => e.device_id === devA).map(e => e.type);
    expect(types).toContain('mqtt_connected');
    expect(types).toContain('disconnected');
  });

  it('locks out brute force attempts', async () => {
    for (let i = 0; i < 5; i++) await connect('dev_b', 'nope').catch(() => {});
    await expect(connect('dev_b', 'secret-b')).rejects.toThrow();
  });
});
