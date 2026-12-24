/**
 * Static analysis of uploaded firmware source (.ino / .cpp / .h) or an Echo JSON config.
 *
 * Uploaded code is UNTRUSTED. It is only ever read as text and never compiled or executed.
 * The analyzer reports what it finds, with line evidence and a confidence level, and never invents
 * sensors that have no evidence in the code.
 */
import { resolveMetric } from './sensors.ts';

export const FIRMWARE_MAX_BYTES = 512 * 1024;
export const FIRMWARE_EXTENSIONS = ['.ino', '.cpp', '.h', '.json'] as const;
export const CONFIG_CONTRACT_VERSION = 2;

export interface Evidence { line: number; text: string }
export interface DetectedSensor {
  metric: string;
  hardware: string;
  confidence: 'high' | 'medium' | 'low';
  pin?: string;
  evidence: Evidence[];
}
export interface FirmwareAnalysis {
  kind: 'source' | 'config';
  lines: number;
  board: string | null;
  sensors: DetectedSensor[];
  pins: { name: string; value: string; line: number }[];
  mqtt: {
    library: string | null;
    host: string | null;
    port: number | null;
    tls: boolean;
    authenticated: boolean;
    topics: Evidence[];
    publishCalls: Evidence[];
    subscribeCalls: Evidence[];
    lastWill: boolean;
  };
  payloadKeys: string[];
  deviceIdDefine: string | null;
  usesEchoConfig: boolean;
  secrets: { kind: string; line: number }[];
  warnings: string[];
  integration: string[];
}

/** Replace string-literal contents and comments with spaces so regexes don't match inside them (line numbers kept). */
function stripComments(src: string): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') { out += ' '; i++; } continue; }
    if (c === '/' && n === '*') {
      out += '  '; i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) { out += src[i] === '\n' ? '\n' : ' '; i++; }
      out += '  '; i += 2; continue;
    }
    if (c === '"' || c === "'") {
      const q = c; out += c; i++;
      while (i < src.length && src[i] !== q && src[i] !== '\n') { if (src[i] === '\\') { out += src[i] + (src[i + 1] ?? ''); i += 2; continue; } out += src[i]; i++; }
      if (i < src.length) { out += src[i]; i++; }
      continue;
    }
    out += c; i++;
  }
  return out;
}

const LIBS: { re: RegExp; metrics: string[]; hardware: string }[] = [
  { re: /#include\s*[<"]DHT(?:esp)?\.h[>"]/, metrics: ['temp', 'humidity'], hardware: 'DHT22' },
  { re: /#include\s*[<"]DallasTemperature\.h[>"]/, metrics: ['temp'], hardware: 'DS18B20' },
  { re: /#include\s*[<"](?:Adafruit_)?MPU6050\.h[>"]/, metrics: ['vibration'], hardware: 'MPU6050' },
  { re: /#include\s*[<"](?:EmonLib)\.h[>"]/, metrics: ['current'], hardware: 'SCT-013 (EmonLib)' }
];

const PIN_HINTS: { re: RegExp; metric: string; hardware: string }[] = [
  { re: /\b(?:PIN_)?(?:PIR|MOTION)\w*/i, metric: 'motion', hardware: 'PIR' },
  { re: /\b(?:PIN_)?(?:DOOR|REED)\w*/i, metric: 'door', hardware: 'Reed switch' },
  { re: /\b(?:PIN_)?(?:MQ\d*|GAS|SMOKE)\w*/i, metric: 'gas', hardware: 'MQ-2' },
  { re: /\b(?:PIN_)?(?:LEAK|WATER|FLOOD)\w*/i, metric: 'leak', hardware: 'Leak probe' },
  { re: /\b(?:PIN_)?(?:CURRENT|CT_|ACS)\w*/i, metric: 'current', hardware: 'Current sensor' }
];

const PUBLIC_BROKERS = ['broker.hivemq.com', 'test.mosquitto.org', 'broker.emqx.io', 'mqtt.eclipseprojects.io'];

export function analyzeFirmware(filename: string, content: string): FirmwareAnalysis {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.json')) return analyzeConfigJson(content);

  const raw = content.replace(/\r\n?/g, '\n');
  const rawLines = raw.split('\n');
  const code = stripComments(raw);
  const lines = code.split('\n');
  const ev = (i: number): Evidence => ({ line: i + 1, text: rawLines[i].trim().slice(0, 160) });

  const a: FirmwareAnalysis = {
    kind: 'source', lines: rawLines.length, board: null, sensors: [], pins: [],
    mqtt: { library: null, host: null, port: null, tls: false, authenticated: false, topics: [], publishCalls: [], subscribeCalls: [], lastWill: false },
    payloadKeys: [], deviceIdDefine: null, usesEchoConfig: false, secrets: [], warnings: [], integration: []
  };
  const sensorMap = new Map<string, DetectedSensor>();
  const addSensor = (metric: string, hardware: string, confidence: DetectedSensor['confidence'], e: Evidence, pin?: string) => {
    const cur = sensorMap.get(metric);
    const rank = { low: 0, medium: 1, high: 2 };
    if (!cur) { sensorMap.set(metric, { metric, hardware, confidence, pin, evidence: [e] }); return; }
    if (cur.evidence.length < 4 && !cur.evidence.some(x => x.line === e.line)) cur.evidence.push(e);
    if (rank[confidence] > rank[cur.confidence]) { cur.confidence = confidence; cur.hardware = hardware; }
    if (pin && !cur.pin) cur.pin = pin;
  };

  const enabledFlags = new Map<string, boolean>();
  lines.forEach((l, i) => {
    const m = l.match(/#define\s+(ENABLE_\w+)\s+(\d)/);
    if (m) enabledFlags.set(m[1], m[2] === '1');
  });

  lines.forEach((l, i) => {
    if (/#include\s*[<"]WiFi\.h[>"]/.test(l)) a.board ??= 'ESP32';
    if (/#include\s*[<"]ESP8266WiFi\.h[>"]/.test(l)) a.board = 'ESP8266';
    if (/#include\s*[<"]WiFiClientSecure\.h[>"]/.test(l)) a.mqtt.tls = true;
    if (/#include\s*[<"]PubSubClient\.h[>"]/.test(l)) a.mqtt.library = 'PubSubClient';
    if (/#include\s*[<"](?:AsyncMqttClient|MQTT|ArduinoMqttClient)\.h[>"]/.test(l)) a.mqtt.library ??= l.match(/[<"](\w+)\.h/)![1];
    if (/#include\s*"echo_config\.h"/.test(l)) a.usesEchoConfig = true;
    for (const lib of LIBS) if (lib.re.test(l)) for (const m of lib.metrics) addSensor(m, lib.hardware, 'high', ev(i));

    const dhtType = l.match(/\bDHT\s+\w+\s*\(\s*\w+\s*,\s*(DHT\d+)\s*\)/);
    if (dhtType) { const hw = dhtType[1]; for (const m of ['temp', 'humidity']) addSensor(m, hw, 'high', ev(i)); }

    const pinDef = l.match(/(?:#define\s+(\w*PIN\w*|\w+_PIN)\s+(\w+))|(?:(?:const(?:expr)?\s+)?(?:u?int(?:8|16|32)?_t|int|byte)\s+(\w*(?:PIN|Pin|pin)\w*)\s*=\s*(\w+))/);
    if (pinDef) {
      const name = pinDef[1] ?? pinDef[3]; const value = pinDef[2] ?? pinDef[4];
      a.pins.push({ name, value, line: i + 1 });
      for (const h of PIN_HINTS) if (h.re.test(name)) {
        // Code guarded by a disabled ENABLE_ flag still counts as evidence, at lower confidence.
        const guarded = [...enabledFlags].some(([flag, on]) => !on && name.toUpperCase().includes(flag.replace('ENABLE_', '')));
        addSensor(h.metric, h.hardware, guarded ? 'low' : 'medium', ev(i), value);
      }
    }
    if (/\b(?:analogRead|digitalRead)\s*\(/.test(l)) {
      for (const h of PIN_HINTS) if (h.re.test(l.replace(/\b(?:analogRead|digitalRead)\b/, ''))) addSensor(h.metric, h.hardware, 'medium', ev(i));
    }

    const setServer = l.match(/setServer\s*\(\s*([^,]+?)\s*,\s*([^)]+?)\s*\)/);
    const hostLit = rawLines[i].match(/(?:MQTT_HOST|MQTT_SERVER|mqtt_server|BROKER\w*)\s*(?:=|\s)\s*"([^"]+)"/i);
    if (hostLit) a.mqtt.host = hostLit[1];
    const portLit = rawLines[i].match(/(?:MQTT_PORT|mqtt_port)\s*(?:=|\s)\s*(\d{2,5})/i);
    if (portLit) a.mqtt.port = Number(portLit[1]);
    if (setServer && !a.mqtt.host) {
      const lit = rawLines[i].match(/setServer\s*\(\s*"([^"]+)"\s*,\s*(\d+)/);
      if (lit) { a.mqtt.host = lit[1]; a.mqtt.port = Number(lit[2]); }
    }

    if (/\.connect\s*\(/.test(l) && /mqtt|client/i.test(l)) {
      const args = l.slice(l.indexOf('.connect(')).split(',');
      if (args.length >= 3 && !/nullptr|NULL/.test(args[1] + args[2])) a.mqtt.authenticated = true;
      if (args.length >= 5) a.mqtt.lastWill = true;
    }
    if (/\.publish\s*\(/.test(l)) a.mqtt.publishCalls.push(ev(i));
    if (/\.subscribe\s*\(/.test(l)) a.mqtt.subscribeCalls.push(ev(i));

    // Topic literals: quoted strings containing "/" that look like MQTT topics (format strings allowed).
    for (const m of rawLines[i].matchAll(/"([A-Za-z0-9_%+#.\-]+(?:\/[A-Za-z0-9_%+#.\-]+)+)"/g)) {
      if (/^(https?:|\/\/|[0-9.]+\/)/.test(m[1]) || m[1].includes('.h')) continue;
      if (a.mqtt.topics.length < 20) a.mqtt.topics.push({ line: i + 1, text: m[1] });
    }
    // JSON keys inside payload format strings: \"temp\":%.1f
    for (const m of rawLines[i].matchAll(/\\"([A-Za-z_][A-Za-z0-9_]*)\\"\s*:/g)) {
      if (!a.payloadKeys.includes(m[1])) a.payloadKeys.push(m[1]);
    }

    const did = rawLines[i].match(/#define\s+(DEVICE_ID|DEVICE_NAME|CLIENT_ID)\s+"([^"]*)"/);
    if (did) a.deviceIdDefine = did[2];

    // Secrets: report location only, never the value.
    if (/(?:PASS(?:WORD)?|PWD|SECRET|TOKEN|API_?KEY)\w*\s*(?:=|\s)\s*"[^"]+"/i.test(rawLines[i]) && !/^\s*\/\//.test(rawLines[i])) {
      a.secrets.push({ kind: /WIFI/i.test(rawLines[i]) ? 'wifi_password' : /MQTT/i.test(rawLines[i]) ? 'mqtt_password' : 'credential', line: i + 1 });
    }
  });

  // Telemetry JSON keys map to metrics (e.g. "hum" -> humidity), as medium-confidence evidence.
  for (const key of a.payloadKeys) {
    const t = resolveMetric(key);
    if (!t) continue;
    const line = rawLines.findIndex(l => l.includes(`\\"${key}\\"`));
    addSensor(t.metric, sensorMap.get(t.metric)?.hardware ?? t.hardware[0], 'medium', ev(Math.max(0, line)));
  }

  a.sensors = [...sensorMap.values()].sort((x, y) => x.metric.localeCompare(y.metric));

  // Warnings
  if (a.mqtt.host && PUBLIC_BROKERS.includes(a.mqtt.host)) a.warnings.push(`Uses the public broker ${a.mqtt.host}: anyone can read and publish its topics. The generated config replaces it with the authenticated Echo broker.`);
  if (a.mqtt.library && !a.mqtt.tls) a.warnings.push('MQTT traffic is not encrypted (no WiFiClientSecure). Enable ECHO_MQTT_TLS in production.');
  if (a.mqtt.library && !a.mqtt.authenticated) a.warnings.push('MQTT connect() is called without username/password. The Echo broker rejects anonymous clients.');
  if (a.secrets.length) a.warnings.push(`Hard-coded credentials found on line(s) ${a.secrets.map(s => s.line).join(', ')}. They were redacted from the stored copy; move them to echo_config.h.`);
  if (!a.mqtt.library) a.warnings.push('No supported MQTT library detected (PubSubClient expected).');
  if (a.sensors.some(s => s.metric === 'gas')) a.warnings.push('MQ-series gas values are uncalibrated. They are stored as % of ADC range, never as ppm.');
  if (!a.sensors.length) a.warnings.push('No sensors could be identified from the code. Add them manually on the device page.');

  // Integration guidance (no code is rewritten automatically).
  if (a.usesEchoConfig) {
    a.integration.push('This sketch already follows the Echo config contract. Download echo_config.h and place it next to the sketch.');
  } else {
    a.integration.push('Add `#include "echo_config.h"` and replace hard-coded broker, credentials and device ID with the ECHO_* macros.');
    if (a.mqtt.topics.length) a.integration.push(`Replace topic literals (line ${[...new Set(a.mqtt.topics.map(t => t.line))].join(', ')}) with ECHO_TOPIC_BASE "/<metric>".`);
    if (a.mqtt.library === 'PubSubClient') a.integration.push('Call mqtt.connect(ECHO_MQTT_CLIENT_ID, ECHO_MQTT_USERNAME, ECHO_MQTT_PASSWORD, ECHO_TOPIC_BASE "/status", 1, true, "{\\"state\\":\\"offline\\"}").');
    a.integration.push('Or start from firmware/echo-node/echo-node.ino, which implements the full contract and keeps the original sensing logic.');
  }
  return a;
}

function analyzeConfigJson(content: string): FirmwareAnalysis {
  const base: FirmwareAnalysis = {
    kind: 'config', lines: content.split('\n').length, board: null, sensors: [], pins: [],
    mqtt: { library: null, host: null, port: null, tls: false, authenticated: false, topics: [], publishCalls: [], subscribeCalls: [], lastWill: false },
    payloadKeys: [], deviceIdDefine: null, usesEchoConfig: true, secrets: [], warnings: [], integration: []
  };
  let obj: any;
  try { obj = JSON.parse(content); } catch { base.warnings.push('Invalid JSON.'); return base; }
  if (!obj || typeof obj !== 'object') { base.warnings.push('Config must be a JSON object.'); return base; }
  const sensors = Array.isArray(obj.sensors) ? obj.sensors : [];
  for (const s of sensors.slice(0, 32)) {
    const key = typeof s === 'string' ? s : s?.metric;
    const t = typeof key === 'string' ? resolveMetric(key) : undefined;
    if (t) base.sensors.push({ metric: t.metric, hardware: typeof s?.hardware === 'string' ? s.hardware.slice(0, 40) : t.hardware[0], confidence: 'high', pin: typeof s?.pin === 'string' || typeof s?.pin === 'number' ? String(s.pin) : undefined, evidence: [] });
    else base.warnings.push(`Unknown sensor "${String(key).slice(0, 32)}" ignored.`);
  }
  if (typeof obj.board === 'string') base.board = obj.board.slice(0, 40);
  if (obj.password || obj.mqtt_password || obj.wifi_password) {
    base.secrets.push({ kind: 'credential', line: 0 });
    base.warnings.push('The config contained credentials. They were not stored.');
  }
  base.integration.push('Config files describe sensors only. Download echo_config.h for the device credentials.');
  return base;
}

/** Remove string values of detected secret assignments from source before storing it. */
export function redactSecrets(content: string): string {
  return content.replace(/((?:PASS(?:WORD)?|PWD|SECRET|TOKEN|API_?KEY)\w*\s*(?:=|\s)\s*")([^"]+)(")/gi, '$1<redacted>$3');
}
