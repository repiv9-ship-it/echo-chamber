/**
 * End-to-end check of the provisioning contract without Supabase: generate a real echo_config.h,
 * run tools/device-sim.ts against the real broker + ingest (in-memory store), and verify what was stored.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateEchoConfig } from '@echo/shared';
import { FakeStore, silentLog } from './fake-store.ts';

const PORT = 19830 + Math.floor(Math.random() * 1000);
process.env.MQTT_PORT = String(PORT);
process.env.MQTT_ALLOW_PLAINTEXT = 'true';

const { DeviceBroker } = await import('../src/broker.ts');
const { AlertEngine } = await import('../src/engine.ts');
const { Ingest } = await import('../src/ingest.ts');
const { hashSecret } = await import('../src/secrets.ts');

const root = fileURLToPath(new URL('../../../', import.meta.url));
const store = new FakeStore();
const engine = new AlertEngine(store, silentLog);
const ingest = new Ingest(store, engine, silentLog);
const broker = new DeviceBroker(store, ingest, silentLog);
const dir = mkdtempSync(join(tmpdir(), 'echo-sim-'));
let devId: string;
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

function runSim(args: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise(resolve => {
    const p = spawn(process.execPath, ['--import', 'tsx', join(root, 'tools/device-sim.ts'), ...args], { cwd: root });
    let out = '';
    p.stdout.on('data', d => (out += d));
    p.stderr.on('data', d => (out += d));
    p.on('exit', code => resolve({ code, out }));
  });
}

beforeAll(async () => {
  devId = store.addDevice({ topicBase: 'echo/acme/lab/node-1', username: 'dev_sim0000000000000000', secretHash: await hashSecret('sim-secret'), offlineAfterS: 3600 });
  await engine.start();
  ingest.start();
  await broker.start();
  const header = generateEchoConfig({
    deviceId: devId, deviceName: 'Node 1', username: 'dev_sim0000000000000000', password: 'sim-secret', topicBase: 'echo/acme/lab/node-1',
    brokerHost: '127.0.0.1', brokerPort: PORT, tls: false, metrics: ['temp', 'humidity', 'door', 'motion']
  });
  writeFileSync(join(dir, 'echo_config.h'), header);
});
afterAll(async () => {
  await Promise.race([broker.stop(), wait(2000)]);
  await ingest.stop();
  rmSync(dir, { recursive: true, force: true });
}, 15_000);

describe('device simulator with a generated echo_config.h', () => {
  it('publishes through the authenticated broker and is ingested', async () => {
    const res = await runSim(['--config', join(dir, 'echo_config.h'), '--interval', '1', '--duration', '3.5', '--crash']);
    expect(res.out).toContain('connected');
    await wait(300);
    await ingest.flush();
    const metrics = new Set(store.telemetry.filter(t => t.device_id === devId).map(t => [...store.sensors.values()].find(s => s.id === t.sensor_id)?.metric));
    expect([...metrics].sort()).toEqual(['door', 'humidity', 'motion', 'temp']);
    const types = store.events.filter(e => e.device_id === devId).map(e => e.type);
    expect(types).toContain('boot');
    expect(types).toContain('mqtt_connected');
    expect(types).toContain('disconnected');
  }, 20_000);

  it('is rejected with a wrong secret', async () => {
    const res = await runSim(['--host', '127.0.0.1', '--port', String(PORT), '--username', 'dev_sim0000000000000000', '--password', 'wrong', '--base', 'echo/acme/lab/node-1', '--duration', '2']);
    expect(res.code).toBe(1);
    expect(res.out).toMatch(/credentials rejected/);
  }, 20_000);
});
