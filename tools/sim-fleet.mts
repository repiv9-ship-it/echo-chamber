/**
 * Runs the device simulator (tools/device-sim.ts) for every device of a workspace, signed like real firmware on the
 * shared HiveMQ broker. Test harness only: each sim labels its messages "source":"device-sim".
 *
 * Usage: npx tsx tools/sim-fleet.mts <org-slug> [--skip slug1,slug2] [--interval 10] [--scenario quiet]
 * Default scenario is quiet (doors closed): outside access hours every simulated door opening would raise a critical alert.
 *
 * Signing keys are derived here from the stored credential hash (as the server does) and written to a private temp
 * echo_config.h per device, which is deleted as soon as the simulator has read it. Keys are never printed.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateEchoConfig } from '@echo/shared';
import { config } from '../apps/server/src/config.ts';
import { db, must } from '../apps/server/src/db.ts';
import { deriveDeviceKey } from '../apps/server/src/signing.ts';
import { externalCaCert } from '../apps/server/src/ca.ts';

const argv = process.argv.slice(2);
const slug = argv[0];
const opt = (k: string) => { const i = argv.indexOf(`--${k}`); return i > 0 ? argv[i + 1] : undefined; };
const skip = new Set((opt('skip') ?? '').split(',').filter(Boolean));
const interval = opt('interval') ?? '10';
const scenario = opt('scenario') ?? 'quiet';
if (!slug) { console.log('Usage: npx tsx tools/sim-fleet.mts <org-slug> [--skip slug1,slug2] [--interval 10]'); process.exit(1); }
if (config.mqtt.mode !== 'hivemq') throw new Error('sim-fleet is for MQTT_MODE=hivemq (signed messages)');

const org = must(await db().from('organizations').select('id').eq('slug', slug).single(), 'org') as { id: string };
const devices = must(await db().from('devices').select('id, name, slug, mqtt_username, topic_base, sensors(metric, enabled), device_credentials(secret_hash)')
  .eq('org_id', org.id).order('name'), 'devices') as Array<{ id: string; name: string; slug: string; mqtt_username: string; topic_base: string;
  sensors: { metric: string; enabled: boolean }[]; device_credentials: { secret_hash: string } | { secret_hash: string }[] | null }>;

const dir = mkdtempSync(join(tmpdir(), 'echo-fleet-'));
const e = config.mqtt.external;
for (const d of devices.filter(x => !skip.has(x.slug))) {
  const cred = Array.isArray(d.device_credentials) ? d.device_credentials[0] : d.device_credentials;
  if (!cred) { console.log(`[fleet] ${d.name}: no credentials, skipped`); continue; }
  const file = join(dir, `${d.slug}.h`);
  writeFileSync(file, generateEchoConfig({
    deviceId: d.id, deviceName: d.name, username: d.mqtt_username, password: null, topicBase: d.topic_base,
    brokerHost: e.host, brokerPort: e.port, tls: e.tls, caCert: e.tls ? externalCaCert() : null,
    metrics: d.sensors.filter(s => s.enabled).map(s => s.metric),
    signing: { key: deriveDeviceKey(config.mqtt.signingKey, d.id, cred.secret_hash) }
  }), { mode: 0o600 });
  const child = spawn(process.execPath, ['--import', 'tsx', 'tools/device-sim.ts', '--config', file, '--interval', interval, '--scenario', scenario], { stdio: ['ignore', 'pipe', 'pipe'] });
  const tag = `[${d.slug}] `;
  child.stdout.on('data', b => process.stdout.write(String(b).split('\n').filter(Boolean).map(l => tag + l + '\n').join('')));
  child.stderr.on('data', b => process.stderr.write(String(b).split('\n').filter(Boolean).map(l => tag + l + '\n').join('')));
  child.on('exit', code => console.log(`${tag}exited (${code})`));
  console.log(`[fleet] started ${d.name} (${d.topic_base})`);
}
setTimeout(() => rmSync(dir, { recursive: true, force: true }), 15_000); // configs read at start-up; remove the keys from disk
