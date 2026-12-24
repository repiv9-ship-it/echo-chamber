import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  analyzeFirmware, customizeOriginalSketch, evaluateReading, generateEchoConfig, parseMetricPayload, parseStatusPayload,
  parseTelemetryBundle, parseTopic, redactSecrets, slugify, topicBase, validateRule, isValidTopicFilter, CONFIG_CONTRACT_VERSION
} from './index.ts';

const rule = { warn_high: 28, crit_high: 32, warn_low: null, crit_low: null, hysteresis: 1, bool_severity: null };

describe('topics', () => {
  it('builds and parses the hierarchical topic', () => {
    const base = topicBase('ahmed', 'r1', 'dev2');
    expect(base).toBe('echo/ahmed/r1/dev2');
    expect(parseTopic(`${base}/temp`)).toEqual({ base, channel: 'temp' });
    expect(parseTopic('/echo/ahmed/r1/dev2/temp')).toBeNull();
    expect(parseTopic('echo/ahmed/r1/dev2/+')).toBeNull();
    expect(parseTopic('echo/ahmed/r1/temp')).toBeNull();
  });
  it('slugifies safely', () => {
    expect(slugify('Room 1 — Main Hall')).toBe('room-1-main-hall');
    expect(slugify('Été Serveur')).toBe('ete-serveur');
    expect(slugify('!!!', 'dev')).toBe('dev');
    expect(slugify('admin', 'x')).toBe('x');
  });
  it('rejects invalid slugs in topic base', () => {
    expect(() => topicBase('Bad Org', 'r1', 'd')).toThrow();
  });
  it('validates filters', () => {
    expect(isValidTopicFilter('echo/a/#')).toBe(true);
    expect(isValidTopicFilter('echo/#/a')).toBe(false);
    expect(isValidTopicFilter('echo/a+/b')).toBe(false);
  });
});

describe('payloads', () => {
  it('parses numbers, JSON and booleans', () => {
    expect(parseMetricPayload('temp', '23.4')).toMatchObject({ ok: true, value: { value: 23.4 } });
    expect(parseMetricPayload('temp', '{"v":21}')).toMatchObject({ ok: true, value: { value: 21 } });
    expect(parseMetricPayload('door', 'OPEN')).toMatchObject({ ok: true, value: { value: 1 } });
    expect(parseMetricPayload('motion', 'false')).toMatchObject({ ok: true, value: { value: 0 } });
  });
  it('rejects invalid readings', () => {
    expect(parseMetricPayload('temp', 'abc').ok).toBe(false);
    expect(parseMetricPayload('humidity', '140').ok).toBe(false);
    expect(parseMetricPayload('temp', '-127').ok).toBe(false); // DS18B20 disconnected probe
    expect(parseMetricPayload('temp', '{bad').ok).toBe(false);
    expect(parseMetricPayload('nope', '1').ok).toBe(false);
    expect(parseMetricPayload('temp', '{"v":1e999}').ok).toBe(false);
  });
  it('ignores implausible device timestamps', () => {
    const r = parseMetricPayload('temp', '{"v":20,"ts":"uptime+123ms"}');
    expect(r.ok && r.value.recordedAt).toBeNull();
  });
  it('parses the legacy telemetry bundle', () => {
    const r = parseTelemetryBundle('{"ts":"x","device":"d","temp":24.1,"hum":45,"door":"closed","motion":true,"level":"normal","gas":300}');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.readings.map(x => x.metric).sort()).toEqual(['door', 'humidity', 'motion', 'temp']);
    expect(r.value.rejected.length).toBe(1); // gas 300% is out of range
  });
  it('parses status', () => {
    expect(parseStatusPayload('{"state":"online"}')).toBe('online');
    expect(parseStatusPayload('offline')).toBe('offline');
    expect(parseStatusPayload('??')).toBeNull();
  });
});

describe('alert evaluation', () => {
  it('applies thresholds with hysteresis', () => {
    expect(evaluateReading(rule, 25)).toBe('normal');
    expect(evaluateReading(rule, 28)).toBe('warning');
    expect(evaluateReading(rule, 33)).toBe('critical');
    expect(evaluateReading(rule, 31.5, 'critical')).toBe('critical');
    expect(evaluateReading(rule, 30.5, 'critical')).toBe('warning');
    expect(evaluateReading(rule, 27.5, 'warning')).toBe('warning');
    expect(evaluateReading(rule, 26.9, 'warning')).toBe('normal');
  });
  it('handles low thresholds and booleans', () => {
    const low = { ...rule, warn_high: null, crit_high: null, warn_low: 30, crit_low: 20 };
    expect(evaluateReading(low, 19)).toBe('critical');
    expect(evaluateReading(low, 25)).toBe('warning');
    expect(evaluateReading({ ...rule, bool_severity: 'critical' }, 1, 'normal', true)).toBe('critical');
    expect(evaluateReading({ ...rule, bool_severity: 'critical' }, 0, 'critical', true)).toBe('normal');
  });
  it('validates rule ordering', () => {
    expect(validateRule({ ...rule, crit_high: 20 })).toMatch(/Critical high/);
    expect(validateRule(rule)).toBeNull();
  });
});

describe('firmware analysis', () => {
  const sketch = readFileSync(new URL('../fixtures/legacy-sketch.ino', import.meta.url), 'utf8');
  it('identifies the original Echo sketch', () => {
    const a = analyzeFirmware('sketch.ino', sketch);
    const metrics = a.sensors.map(s => s.metric);
    expect(metrics).toEqual(expect.arrayContaining(['temp', 'humidity', 'motion', 'door', 'gas']));
    expect(a.sensors.find(s => s.metric === 'temp')?.hardware).toBe('DHT22');
    expect(a.sensors.find(s => s.metric === 'gas')?.confidence).not.toBe('high');
    expect(a.mqtt.library).toBe('PubSubClient');
    expect(a.mqtt.host).toBe('broker.hivemq.com');
    expect(a.mqtt.port).toBe(1883);
    expect(a.mqtt.authenticated).toBe(false);
    expect(a.mqtt.lastWill).toBe(true);
    expect(a.deviceIdDefine).toBe('serverroom01');
    expect(a.mqtt.topics.map(t => t.text)).toContain('echo/%s/telemetry');
    expect(a.warnings.join(' ')).toMatch(/public broker/);
  });
  it('ignores sensors mentioned only in comments', () => {
    const a = analyzeFirmware('x.ino', '// #include <DallasTemperature.h>\n/* DHT dht(4, DHT22); */\n#include <PubSubClient.h>');
    expect(a.sensors).toEqual([]);
  });
  it('redacts secrets', () => {
    const src = 'const char* WIFI_PASS = "hunter2";\n#define MQTT_PASSWORD "s3cret"';
    expect(analyzeFirmware('a.ino', src).secrets.length).toBe(2);
    const red = redactSecrets(src);
    expect(red).not.toContain('hunter2');
    expect(red).not.toContain('s3cret');
  });
  it('parses JSON configs', () => {
    const a = analyzeFirmware('c.json', '{"sensors":["temp",{"metric":"hum","pin":4},"bogus"]}');
    expect(a.sensors.map(s => s.metric)).toEqual(['temp', 'humidity']);
    expect(a.warnings.join()).toMatch(/bogus/);
  });
});

describe('provisioning', () => {
  it('generates an escaped config header', () => {
    const h = generateEchoConfig({
      deviceId: 'abc', deviceName: 'Dev "2"\nX', username: 'dev_abc', password: 'p"w', topicBase: 'echo/a/r1/d2',
      brokerHost: 'mqtt.example.com', brokerPort: 8883, tls: true, metrics: ['temp', 'humidity', 'gas']
    });
    expect(h).toContain('#define ECHO_TOPIC_BASE "echo/a/r1/d2"');
    expect(h).toContain('#define ECHO_MQTT_PASSWORD "p\\"w"');
    expect(h).toContain('#define ECHO_SENSOR_DHT22 1');
    expect(h).toContain('#define ECHO_SENSOR_MQ2 1');
    expect(h).toContain('#define ECHO_SENSOR_PIR 0');
    expect(h).not.toMatch(/device "Dev "2"\n/);
  });

  it('defines every ECHO_* symbol the reference firmware uses (contract test)', () => {
    const fw = readFileSync(new URL('../../../firmware/echo-node/echo-node.ino', import.meta.url), 'utf8');
    const used = new Set(fw.match(/\bECHO_[A-Z0-9_]+\b/g));
    // ECHO_SIGNED is computed in the firmware; ECHO_SIGN_KEY selects the shared-broker mode, ECHO_MQTT_PASSWORD the login mode.
    const optional = new Set(['ECHO_MQTT_CA_CERT', 'ECHO_MQTT_TLS_INSECURE', 'ECHO_SIGNED', 'ECHO_SIGN_KEY']);
    for (const [tls, signing] of [[true, null], [false, null], [true, { key: 'ab'.repeat(32) }]] as const) {
      const h = generateEchoConfig({
        deviceId: 'u', deviceName: 'n', username: 'dev_x', password: 'p', topicBase: 'echo/a/r1/d2',
        brokerHost: 'h', brokerPort: 1883, tls, metrics: ['temp'], signing
      });
      const defined = new Set([...h.matchAll(/^#define (ECHO_[A-Z0-9_]+)/gm)].map(m => m[1]));
      if (signing) {
        expect(defined.has('ECHO_SIGN_KEY')).toBe(true);
        expect(h).not.toContain('ECHO_MQTT_PASSWORD'); // nothing secret is sent to a public broker
        optional.add('ECHO_MQTT_PASSWORD');
      }
      const missing = [...used].filter(s => !defined.has(s) && !optional.has(s));
      expect(missing).toEqual([]);
      expect(h).toContain(`#define ECHO_CONFIG_VERSION ${CONFIG_CONTRACT_VERSION}`);
      expect(fw).toContain(`ECHO_CONFIG_VERSION != ${CONFIG_CONTRACT_VERSION}`);
    }
  });

  it('analyzes the reference firmware as already integrated', () => {
    const fw = readFileSync(new URL('../../../firmware/echo-node/echo-node.ino', import.meta.url), 'utf8');
    const a = analyzeFirmware('echo-node.ino', fw);
    expect(a.secrets).toEqual([]);
    expect(a.usesEchoConfig).toBe(true);
    expect(a.sensors.map(s => s.metric)).toEqual(expect.arrayContaining(['temp', 'humidity', 'motion', 'door']));
  });
});

describe('reference sketch customization', () => {
  const source = readFileSync(new URL('../../../firmware/original/sketch.ino', import.meta.url), 'utf8');
  it('changes only the device id, topics, topic buffer sizes and MQ-2 switch', () => {
    const r = customizeOriginalSketch({ source, topicBase: 'echo/ahmed-lab/server-room/rack-a-node', deviceSlug: 'rack-a-node', deviceName: 'Rack A Node', gas: true });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.content).toContain('#define TOPIC_BASE "echo/ahmed-lab/server-room/rack-a-node"');
    expect(r.content).toContain('#define DEVICE_ID "rack-a-node"');
    expect(r.content).toContain('"%s/telemetry", TOPIC_BASE');
    expect(r.content).toContain('#define ENABLE_MQ2 1');
    expect(r.content).not.toMatch(/topic\w*\[48\]/);
    // the full topic fits the new buffer
    expect('echo/ahmed-lab/server-room/rack-a-node/telemetry'.length).toBeLessThan(128);
    // everything else is identical: same lines apart from the changed ones and the added header/defines
    const before = source.replace(/\r\n/g, '\n').split('\n');
    const after = new Set(r.content.split('\n'));
    const changed = before.filter(l => !after.has(l));
    expect(changed.length).toBeLessThanOrEqual(7);
  });
  it('refuses a source without the expected structure', () => {
    expect(customizeOriginalSketch({ source: 'void setup(){}', topicBase: 'echo/a/b/c', deviceSlug: 'c', deviceName: 'C', gas: false }).ok).toBe(false);
  });
});

import { parseSchedule, withinSchedule } from './schedule.ts';
describe('access schedule', () => {
  it('handles windows that cross midnight and time zones', () => {
    const night = parseSchedule({ enabled: true, tz: 'UTC', days: [5], start: '22:00', end: '06:00' })!;
    expect(withinSchedule(night, new Date('2026-12-11T23:00:00Z'))).toBe(true);  // Fri 23:00
    expect(withinSchedule(night, new Date('2026-12-12T05:00:00Z'))).toBe(true);  // Sat 05:00, window started Friday
    expect(withinSchedule(night, new Date('2026-12-12T07:00:00Z'))).toBe(false);
    const paris = parseSchedule({ enabled: true, tz: 'Europe/Paris', days: [5], start: '08:00', end: '09:00' })!;
    expect(withinSchedule(paris, new Date('2026-12-11T07:30:00Z'))).toBe(true);  // 08:30 in Paris (UTC+1)
    expect(parseSchedule({ start: '25:00', end: '06:00' })).toBeNull();
  });
});

import { badgeRecord, normalizeUid, parsePeople, presenceAt, responsibleAt, type BadgeRecord } from './access.ts';
describe('badge access log', () => {
  it('normalizes card UIDs and validates people', () => {
    expect(normalizeUid('04:a1:b2:c3')).toBe('04A1B2C3');
    expect(normalizeUid('04 A1 B2 C3 5D 80')).toBe('04A1B2C35D80');
    expect(normalizeUid('xyz')).toBeNull();
    expect(normalizeUid('<script>')).toBeNull();
    const people = parsePeople([{ name: ' Ahmed ', uid: '04a1b2c3' }, { name: 'Dup', uid: '04:A1:B2:C3' }, { name: '', uid: 'AABB' }, null, { name: 'Sara', uid: 'deadbeef', role: 'Tech' }]);
    expect(people.map(p => p.name)).toEqual(['Ahmed', 'Sara']);
    expect(people[1]).toMatchObject({ uid: 'DEADBEEF', role: 'Tech' });
  });
  it('tracks who is inside and who entered last', () => {
    const ev = (type: string, uid: string, person: string, at: string, room = 'r1') =>
      badgeRecord({ type, data: { uid, person, room_id: room }, occurred_at: at }) as BadgeRecord;
    const log = [
      ev('badge_in', 'AA01', 'Ahmed', '2026-12-11T08:00:00Z'),
      ev('badge_in', 'BB02', 'Sara', '2026-12-11T09:00:00Z'),
      ev('badge_in', 'CC03', 'Other room', '2026-12-11T09:30:00Z', 'r2'),
      ev('badge_out', 'BB02', 'Sara', '2026-12-11T10:00:00Z'),
      ev('badge_unknown', 'EE05', '', '2026-12-11T10:30:00Z')
    ];
    expect(badgeRecord({ type: 'door_opened', data: {}, occurred_at: '2026-12-11T08:00:00Z' })).toBeNull();
    const now = presenceAt(log, 'r1', '2026-12-11T11:00:00Z');
    expect(now.inside.map(r => r.person)).toEqual(['Ahmed']);
    expect(now.lastEntry?.person).toBe('Sara');
    // At 09:15 both were inside: the most recent entrant is the main responsible.
    expect(responsibleAt(log, 'r1', '2026-12-11T09:15:00Z').person?.person).toBe('Sara');
    // After Sara left, Ahmed (still inside) is responsible even though Sara entered later.
    expect(responsibleAt(log, 'r1', '2026-12-11T10:15:00Z')).toMatchObject({ stillInside: true, person: { person: 'Ahmed' } });
    expect(responsibleAt(log, 'r1', '2026-12-11T07:00:00Z').person).toBeNull();
  });
});
