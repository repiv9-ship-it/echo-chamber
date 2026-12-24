/**
 * Echo Chamber device simulator: a TEST HARNESS, not a data source.
 *
 * It connects to the broker exactly like a real node (per-device username/secret, the device's own topic base,
 * retained status + LWT, /config subscription), so it exercises the real ingest -> storage -> alerts -> UI path.
 * Every status and event it publishes is labelled `"source":"device-sim"`, so simulated runs are identifiable.
 *
 * With a config that defines ECHO_SIGN_KEY (MQTT_MODE=hivemq), it behaves like the firmware on a shared public
 * broker: no login, no LWT, every message carries "t" and an HMAC "sig", and config messages are verified.
 *
 * Usage
 *   npm run sim -- --config path/to/echo_config.h [options]
 *   npm run sim -- --host localhost --port 1883 --username dev_xxx --password ... --base echo/ws/room/dev [options]
 *
 * Options
 *   --metrics temp,humidity,door,motion   metrics to publish (default: from ECHO_SENSOR_* flags, else temp,humidity)
 *   --interval 5                          seconds between readings (default 5)
 *   --scenario normal|quiet|overheat|humid|door-left-open|flapping|bad-payload   (quiet: doors stay closed, no motion)
 *   --duration 0                          seconds to run (0 = until Ctrl+C)
 *   --crash                               on exit, drop the TCP connection without DISCONNECT (fires the LWT)
 *   --ca file.pem                         CA certificate for TLS brokers (or ECHO_MQTT_CA_CERT in the config)
 *   --insecure                            TLS without certificate verification (local testing only)
 */
import { readFileSync } from 'node:fs';
import mqtt, { type IClientOptions, type MqttClient } from 'mqtt';
import { signBody, verifySigned } from '../apps/server/src/signing.ts';

type Args = Record<string, string | boolean>;
function parseArgs(argv: string[]): Args {
  const out: Args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = true;
    else { out[key] = next; i++; }
  }
  return out;
}

/** Reads the #define values the firmware uses from a generated echo_config.h. */
function readEchoConfig(path: string): Record<string, string> {
  const src = readFileSync(path, 'utf8').replace(/\r/g, '');
  const defs: Record<string, string> = {};
  const lines = src.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^#define\s+(ECHO_[A-Z0-9_]+)\s*(.*)$/);
    if (!m) continue;
    let value = m[2];
    while (value.endsWith('\\') && i + 1 < lines.length) value = value.slice(0, -1) + lines[++i];
    const strings = [...value.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(s => s[1].replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\'));
    defs[m[1]] = strings.length ? strings.join('') : value.trim();
  }
  return defs;
}

const FLAG_METRICS: Record<string, string[]> = {
  ECHO_SENSOR_DHT22: ['temp', 'humidity'], ECHO_SENSOR_PIR: ['motion'], ECHO_SENSOR_DOOR: ['door'],
  ECHO_SENSOR_MQ2: ['gas'], ECHO_SENSOR_LEAK: ['leak'], ECHO_SENSOR_CURRENT: ['current'], ECHO_SENSOR_MPU6050: ['vibration']
};

const args = parseArgs(process.argv.slice(2));
const cfg = typeof args.config === 'string' ? readEchoConfig(args.config) : {};
const pick = (arg: string, def: string, fallback?: string) => (typeof args[arg] === 'string' ? (args[arg] as string) : cfg[def] ?? fallback);

const host = pick('host', 'ECHO_MQTT_HOST', 'localhost')!;
const tls = args.tls === true || cfg.ECHO_MQTT_TLS === '1';
const port = Number(pick('port', 'ECHO_MQTT_PORT', tls ? '8883' : '1883'));
const username = pick('username', 'ECHO_MQTT_USERNAME');
const password = pick('password', 'ECHO_MQTT_PASSWORD') ?? process.env.ECHO_SIM_PASSWORD;
let base = pick('base', 'ECHO_TOPIC_BASE');
const intervalS = Math.max(1, Number(args.interval ?? 5));
const durationS = Number(args.duration ?? 0);
const scenario = String(args.scenario ?? 'normal');
const metrics = typeof args.metrics === 'string'
  ? args.metrics.split(',').map(s => s.trim()).filter(Boolean)
  : Object.entries(FLAG_METRICS).filter(([f]) => cfg[f] === '1').flatMap(([, m]) => m);
if (!metrics.length) metrics.push('temp', 'humidity');

const signKey = typeof args['sign-key'] === 'string' ? args['sign-key'] as string : cfg.ECHO_SIGN_KEY;
const signed = Boolean(signKey);
if (signed && !/^[0-9a-f]{64}$/.test(signKey!)) {
  console.error('ECHO_SIGN_KEY is a placeholder or invalid: rotate the device secret and download a fresh echo_config.h.');
  process.exit(2);
}
if (!username || (!signed && (!password || password.startsWith('<'))) || !base) {
  console.error('Missing credentials. Pass --config <echo_config.h> (downloaded right after registering or rotating the secret),\n' +
    'or --username, --password (or ECHO_SIM_PASSWORD) and --base.');
  process.exit(2);
}

const ca = typeof args.ca === 'string' ? readFileSync(args.ca) : cfg.ECHO_MQTT_CA_CERT ? Buffer.from(cfg.ECHO_MQTT_CA_CERT) : undefined;
const bootId = Math.random().toString(16).slice(2, 10);
const status = (state: 'online' | 'offline') => JSON.stringify({ state, boot: bootId, fw: 'device-sim', source: 'device-sim' });

const opts: IClientOptions = {
  clientId: username,
  ...(signed ? {} : { username, password }),
  protocolVersion: 4,
  keepalive: 30,
  reconnectPeriod: 5000,
  connectTimeout: 10_000,
  ...(signed ? {} : { will: { topic: `${base}/status`, payload: Buffer.from(status('offline')), qos: 1 as const, retain: true } }),
  ...(tls ? { ca, rejectUnauthorized: args.insecure !== true } : {})
};
const url = `${tls ? 'mqtts' : 'mqtt'}://${host}:${port}`;
console.log(`[sim] SIMULATED DEVICE ${username} -> ${url}  base=${base}  metrics=${metrics.join(',')}  scenario=${scenario}${signed ? '  (signed, shared broker)' : ''}`);
if (tls && args.insecure === true) console.warn('[sim] WARNING: TLS certificate verification disabled');

const client: MqttClient = mqtt.connect(url, opts);
let seq = 0;
let tick = 0;
const state = { temp: 22 + Math.random(), humidity: 45 + Math.random() * 3, gas: 12, current: 3.2, vibration: 0.05, door: false, motion: false, leak: false };

/** Signed mode: {"v":1} -> {"t":<unix>,"v":1,"sig":"..."} (same format as the firmware). */
const wire = (topic: string, payload: string) => {
  if (!signed || !payload.startsWith('{')) return payload;
  const rest = payload.slice(1);
  return signBody(signKey!, topic, `{"t":${Math.floor(Date.now() / 1000)}${rest === '}' ? '' : ','}${rest}`);
};
const pub = (channel: string, payload: string, retain = false) =>
  new Promise<void>(resolve => client.publish(`${base}/${channel}`, wire(`${base}/${channel}`, payload), { qos: channel === 'status' ? 1 : 0, retain: retain && !signed }, err => {
    if (err) console.warn(`[sim] publish to ${channel} failed: ${err.message}`);
    resolve();
  }));
const event = (type: string, severity: 'info' | 'warning' | 'critical', detail: string) =>
  pub('events', JSON.stringify({ id: `${bootId}-${++seq}`, ts: new Date().toISOString(), type, severity, detail, source: 'device-sim' }));

client.on('connect', () => {
  console.log('[sim] connected');
  void pub('status', status('online'), true);
  client.subscribe(`${base}/config`, { qos: 1 }, (err, granted) => {
    if (err || granted?.[0]?.qos === 128) console.warn('[sim] config subscription refused');
  });
  void event('boot', 'info', 'simulator started');
});
client.on('message', (topic, payload) => {
  if (topic !== `${base}/config`) return;
  try {
    let text = payload.toString();
    if (signed) {
      const v = verifySigned(signKey!, topic, text);
      if (!v.ok) { console.warn(`[sim] ignored config message: ${v.reason}`); return; }
      text = v.body;
    }
    const next = JSON.parse(text).topic_base;
    if (typeof next === 'string' && next !== base && /^echo\/[a-z0-9-]+\/[a-z0-9-]+\/[a-z0-9-]+$/.test(next)) {
      console.log(`[sim] topic base changed by platform: ${base} -> ${next}; reconnecting`);
      const old = base;
      base = next;
      client.unsubscribe(`${old}/config`);
      if (!signed) client.options.will = { topic: `${base}/status`, payload: Buffer.from(status('offline')), qos: 1, retain: true };
      client.end(false, {}, () => client.reconnect());
    }
  } catch { /* ignore malformed config */ }
});
client.on('error', err => {
  console.error(`[sim] ${err.message}`);
  if (/not authorized|bad user ?name or password/i.test(err.message)) {
    console.error('[sim] credentials rejected: the secret may have been rotated, or the device deleted.');
    process.exit(1);
  }
});
client.on('offline', () => console.log('[sim] offline, retrying…'));

const walk = (v: number, step: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v + (Math.random() - 0.5) * step));

async function step() {
  if (!client.connected) return;
  tick++;
  const ts = new Date().toISOString();
  switch (scenario) {
    case 'overheat': state.temp += 0.6 + Math.random() * 0.3; break;          // ramps through warning and critical
    case 'humid': state.humidity = Math.min(95, state.humidity + 1.5); break;
    case 'door-left-open': if (tick === 2) state.door = true; break;
    case 'flapping': state.temp = tick % 4 < 2 ? 29 + Math.random() : 26 + Math.random(); break;
    default: state.temp = walk(state.temp, 0.3, 18, 26); state.humidity = walk(state.humidity, 1, 30, 60);
  }
  state.gas = walk(state.gas, 2, 5, 25);
  state.current = walk(state.current, 0.2, 0.5, 8);
  state.vibration = walk(state.vibration, 0.02, 0, 0.3);
  if (scenario === 'quiet') { state.door = false; state.motion = false; }
  else if (scenario !== 'door-left-open' && Math.random() < 0.05) state.door = !state.door;
  if (scenario !== 'quiet') state.motion = Math.random() < 0.15;

  if (scenario === 'bad-payload' && tick % 3 === 0) {
    await pub('temp', '{"v":"not-a-number"}');       // must be rejected by the platform and logged as invalid_payload
    await pub('humidity', '9999');                     // out of plausible range
    console.log('[sim] sent invalid payloads');
    return;
  }

  const values: Record<string, string> = {
    temp: state.temp.toFixed(1), humidity: state.humidity.toFixed(1), gas: state.gas.toFixed(1), current: state.current.toFixed(2),
    vibration: state.vibration.toFixed(3), door: JSON.stringify(state.door ? 'open' : 'closed'), motion: String(state.motion), leak: String(state.leak)
  };
  for (const m of metrics) if (values[m] !== undefined) await pub(m, `{"v":${values[m]},"ts":"${ts}"}`);
  console.log(`[sim] #${tick} ${metrics.map(m => `${m}=${values[m] ?? '?'}`).join(' ')}`);
}

const timer = setInterval(() => void step(), intervalS * 1000);
const stop = () => {
  clearInterval(timer);
  if (args.crash === true) {
    console.log('[sim] simulating a crash: dropping the connection without DISCONNECT (LWT will fire)');
    client.stream.destroy();
    setTimeout(() => process.exit(0), 200);
    return;
  }
  void pub('status', status('offline'), true).then(() => client.end(false, {}, () => process.exit(0)));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
if (durationS > 0) setTimeout(stop, durationS * 1000);
