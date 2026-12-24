import { describe, expect, it } from 'vitest';
import { assignPins, boardById, BOARDS, buildHeader, buildMetrics, checkBuild, crc32, parseBuild, PARTS, pinProblem, settingsBlob, SETTINGS_SIZE, type DeviceBuild, wiresOf, settingsHeader } from './boards';

const build = (board: string, ids: string[]) => ({ board, telemetryMs: 10_000, parts: assignPins(boardById(board)!, ids.map(part => ({ part }))).parts });

describe('boards and wiring', () => {
  it('gives every single part a working place on every board', () => {
    for (const b of BOARDS) for (const p of PARTS) expect(checkBuild(build(b.id, [p.id])).filter(c => c.level === 'error'), `${b.id} ${p.id}`).toEqual([]);
  });
  it('fits a full sensor node on the ESP32 with the reference pins', () => {
    const b = build('esp32-devkit', ['dht22', 'pir', 'door', 'mq2', 'mpu6050', 'rc522', 'relay', 'led', 'buzzer', 'leak']);
    expect(checkBuild(b).filter(c => c.level === 'error')).toEqual([]);
    expect(b.parts.find(p => p.part === 'dht22')!.pins.data).toBe(15);
    expect(b.parts.find(p => p.part === 'mq2')!.pins.ao).toBe(34);
    expect(new Set(b.parts.flatMap(p => Object.values(p.pins))).size).toBe(b.parts.flatMap(p => Object.values(p.pins)).length);
    expect(buildMetrics(b).sort()).toEqual(['door', 'gas', 'humidity', 'leak', 'motion', 'temp', 'vibration']);
  });
  it('fits a badge reader with door and climate on an ESP8266 and says so when it is full', () => {
    expect(checkBuild(build('nodemcu', ['rc522', 'dht22', 'door'])).filter(c => c.level === 'error')).toEqual([]);
    const full = assignPins(boardById('nodemcu')!, ['rc522', 'dht22', 'door', 'pir', 'relay', 'led', 'leak'].map(part => ({ part })));
    expect(full.missing.length).toBeGreaterThan(0);
    expect(checkBuild({ board: 'nodemcu', telemetryMs: 10_000, parts: full.parts }).some(c => /no pin left/.test(c.text))).toBe(true);
  });
  it('refuses pins that cannot do the job', () => {
    const esp = boardById('esp32-devkit')!, node = boardById('nodemcu')!;
    expect(pinProblem(esp, 'out', 34)).toMatch(/only read/); expect(pinProblem(esp, 'pullup', 35)).toMatch(/only read/); expect(pinProblem(node, 'pullup', 16)).toMatch(/pull-up/);
    expect(pinProblem(esp, 'adc', 25)).toMatch(/analog/); expect(pinProblem(esp, 'out', 1)).toMatch(/Reserved/);
    expect(pinProblem(node, 'pullup', 15)).toMatch(/not start/); expect(pinProblem(node, 'sck', 5)).toMatch(/D5/); expect(pinProblem(node, 'out', 17)).toBeTruthy();
    const two: DeviceBuild = { board: 'esp32-devkit', telemetryMs: 10_000, parts: [{ part: 'dht22', pins: { data: 15 } }, { part: 'pir', pins: { out: 15 } }, { part: 'ds18b20', pins: { data: 13 } }] };
    expect(checkBuild(two).filter(c => c.level === 'error').map(c => c.text)).toEqual([expect.stringMatching(/used by both/), expect.stringMatching(/same thing/)]);
  });
  it('every pin that is offered or reserved is printed on the board', () => {
    for (const b of BOARDS) { const on = new Set([...b.left, ...b.right].map(p => p.io)); for (const n of [...b.adc, ...Object.keys(b.care).map(Number)]) expect(on.has(n), `${b.id} ${n}`).toBe(true); }
  });
  it('keeps chosen pins when parts are added', () => {
    const r = assignPins(boardById('esp32-devkit')!, [{ part: 'dht22', pins: { data: 33 } }, { part: 'leak' }]);
    expect(r.parts[0].pins.data).toBe(33); expect(r.parts[1].pins.do).not.toBe(33);
  });
  it('only lets known names and numbers reach the compiler', () => {
    expect(parseBuild({ board: 'esp32-devkit"\n#include', parts: [] })).toBeNull();
    expect(parseBuild({ board: 'esp32-devkit', parts: [{ part: 'dht22', pins: { data: '15; system()' } }] })).toBeNull();
    expect(parseBuild({ board: 'esp32-devkit', parts: [{ part: 'x', pins: {} }] })).toBeNull();
    const b = parseBuild({ board: 'esp32-devkit', parts: [{ part: 'relay', pins: { in: 26, evil: 1 }, invert: true }], telemetryMs: 5000 })!;
    expect(b.parts).toEqual([{ part: 'relay', pins: { in: 26 }, invert: true }]);
    const h = buildHeader(b);
    expect(h).toContain('#define ECHO_RELAY_IN 26'); expect(h).toContain('#define ECHO_RELAY_INVERT 1'); expect(h).toContain('#define ECHO_HAS_DHT22 0');
  });
  it('writes settings the firmware can check, with any Wi-Fi password', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    const blob = settingsBlob({ id: 'x', user: 'u', host: 'h', port: 8883, tls: true, base: 'echo/a/b/c', ssid: 'Café "5"', wifi: 'p\\a"ß=\n', key: 'k' });
    expect(blob.length).toBe(SETTINGS_SIZE);
    const v = new DataView(blob.buffer), len = v.getUint32(8, true), body = blob.slice(16, 16 + len);
    expect(crc32(body)).toBe(v.getUint32(12, true));
    const parts = new TextDecoder().decode(body).split('\0'), map = Object.fromEntries(Array.from({ length: (parts.length - 2) / 2 }, (_, i) => [parts[2 * i], parts[2 * i + 1]]));
    expect(map).toMatchObject({ ssid: 'Café "5"', wifi: 'p\\a"ß=\n', port: '8883', tls: '1' });
    expect(() => settingsBlob({ id: 'x', user: 'u', host: 'h', port: 1, tls: true, ca: 'c'.repeat(5000), base: 'b', ssid: '', wifi: '' })).toThrow(/too long/);
  });
  it('lists every wire, each one ending at a pin the board really has', () => {
    for (const b of BOARDS) for (const p of PARTS) {
      const { parts, missing } = assignPins(b, [{ part: p.id }]);
      if (missing.length) continue;
      const w = wiresOf({ board: b.id, parts });
      expect(w.length, `${b.id} ${p.id}`).toBe(p.pins.length + (p.gnd ? 1 : 0) + (p.power ? 1 : 0));
      for (const x of w) { const pin = b[x.side][x.row]; expect(x.kind === 'signal' ? parts[0].pins[p.pins.find(q => q.label === x.from)!.role] : pin.power).toBe(x.kind === 'signal' ? pin.io : x.kind === 'ground' ? 'GND' : p.power); }
    }
  });
  it('writes settings as C text that cannot break out of its quotes', () => {
    const h = settingsHeader({ id: 'i', user: 'u', host: 'h', port: 1883, tls: false, base: 'b', pass: 'x', ssid: 'a"; int evil; //', wifi: 'é\\\n??/' });
    expect(h).toContain('#define ECHO_WIFI_SSID "a\\"; int evil; //"'); expect(h).toContain('#define ECHO_WIFI_PASS "\\303\\251\\\\\\012\\077\\077/"');
    expect(h.split('\n').every(l => !l || l.startsWith('//') || l.startsWith('#'))).toBe(true);
  });
});
