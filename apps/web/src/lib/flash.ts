/// <reference types="w3c-web-serial" />
/**
 * Uploads a compiled program to an ESP board over USB, straight from the browser (Web Serial, Chrome and Edge), like the
 * Arduino IDE does: talk to the chip's boot program, write the flash, read the checksums back, restart.
 * The settings (Wi-Fi, key) are added here and never leave the computer.
 */
import type { Chip } from '@echo/shared';

export interface Program { sha: string; chip: Chip; size: number; settingsOffset: number; segments: { offset: number; name: string; data: string }[] }
export type FlashStep = { at: 'connect' } | { at: 'write'; percent: number } | { at: 'restart' };

export const canFlash = () => typeof navigator !== 'undefined' && 'serial' in navigator && window.isSecureContext;

const CHIPS: Record<string, { chip: Chip; name: string }> = { ESP32: { chip: 'esp32', name: 'ESP32' }, 'ESP32-S3': { chip: 'esp32s3', name: 'ESP32-S3' }, 'ESP32-C3': { chip: 'esp32c3', name: 'ESP32-C3' }, ESP8266: { chip: 'esp8266', name: 'ESP8266' } };
const nameOf = (c: Chip) => Object.values(CHIPS).find(x => x.chip === c)!.name;

/** USB chips found on ESP boards; used to name what the person picked. */
const USB: Record<string, string> = { '10c4:ea60': 'CP210x', '1a86:7523': 'CH340', '1a86:55d4': 'CH9102', '1a86:55d3': 'CH343', '0403:6001': 'FT232', '303a:1001': 'ESP32 built-in USB' };
export function portName(p: SerialPort): string {
  const { usbVendorId: v, usbProductId: d } = p.getInfo();
  if (v === undefined) return 'Serial port without USB (probably Bluetooth)';
  const hex = (n = 0) => n.toString(16).padStart(4, '0');
  return USB[`${hex(v)}:${hex(d)}`] ?? `USB device ${hex(v)}:${hex(d)}`;
}
export const isUsb = (p: SerialPort) => p.getInfo().usbVendorId !== undefined;

const bytes = (b64: string) => Uint8Array.from(atob(b64), c => c.charCodeAt(0));

export async function flash(port: SerialPort, program: Program, settings: Uint8Array, opts: { onStep: (s: FlashStep) => void; onLog: (line: string) => void; baud?: number }): Promise<{ mac: string | null }> {
  const { ESPLoader, Transport } = await import('esptool-js');
  const transport = new Transport(port, false), terminal = { clean() {}, writeLine: opts.onLog, write: (s: string) => { if (s.trim()) opts.onLog(s); } };
  try {
    opts.onStep({ at: 'connect' });
    const loader = new ESPLoader({ transport, baudrate: opts.baud ?? 460_800, terminal });
    await loader.main();
    const found = CHIPS[loader.chip.CHIP_NAME];
    if (found?.chip !== program.chip) throw new Error(`This is an ${found?.name ?? loader.chip.CHIP_NAME} board, but the program was made for an ${nameOf(program.chip)}. Go back and choose the right board.`);
    const mac = await loader.chip.readMac(loader).catch(() => null);
    const files = [...program.segments.map(s => ({ data: bytes(s.data), address: s.offset })), { data: settings, address: program.settingsOffset }];
    const total = files.reduce((n, f) => n + f.data.length, 0), before = files.map((_, i) => files.slice(0, i).reduce((n, f) => n + f.data.length, 0));
    await loader.writeFlash({ fileArray: files, flashMode: 'keep', flashFreq: 'keep', flashSize: 'keep', eraseAll: false, compress: true, calculateMD5Hash: md5,
      reportProgress: (i, done, all) => opts.onStep({ at: 'write', percent: Math.min(100, Math.round(((before[i] + (done / Math.max(1, all)) * files[i].data.length) / total) * 100)) }) });
    opts.onStep({ at: 'restart' });
    await loader.after('hard_reset');
    return { mac };
  } catch (e) { throw new Error(explain(e)); }
  finally { await transport.disconnect().catch(() => {}); }
}

/** What went wrong, in words that say what to do. */
export function explain(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/already open|failed to open|access denied|in use/i.test(m)) return 'Another program is using this port. Close the Arduino IDE and its serial monitor, then try again.';
  if (/failed to connect|no serial data|timeout|sync/i.test(m)) return 'The board does not answer. Put it into upload mode with its buttons (see below), check that the cable can carry data, then try again.';
  if (/md5|does not match/i.test(m)) return 'What was written does not match the program. Try again with a shorter cable or another USB port, without a hub.';
  if (/device has been lost|disconnected|networkerror/i.test(m)) return 'The board was unplugged or restarted. Check the cable and try again.';
  return m;
}

/** Reads what the board prints. reset: restart it first, so the start-up messages are seen. Returns a stop function. */
export async function monitor(port: SerialPort, onLine: (l: string) => void, reset = true): Promise<() => Promise<void>> {
  await port.open({ baudRate: 115_200 });
  if (reset) {
    await port.setSignals({ dataTerminalReady: false, requestToSend: true });
    await new Promise(r => setTimeout(r, 120));
    await port.setSignals({ dataTerminalReady: false, requestToSend: false });
  }
  const reader = port.readable!.getReader(), text = new TextDecoder();
  let rest = '', stopped = false;
  const loop = (async () => {
    try {
      while (!stopped) {
        const { value, done } = await reader.read();
        if (done) break;
        rest += text.decode(value, { stream: true });
        const lines = rest.split(/\r?\n/);
        rest = lines.pop()!.slice(-2000);
        // the first bytes of the ESP8266 come at another speed and look like noise
        for (const l of lines) if (l.trim() && !/[\ufffd\u0000-\u0008]/.test(l)) onLine(l.slice(0, 400));
      }
    } catch (e) { if (!stopped) onLine(`(${explain(e)})`); }
  })();
  return async () => { if (stopped) return; stopped = true; await reader.cancel().catch(() => {}); await loop; reader.releaseLock(); await port.close().catch(() => {}); };
}

/** What a line from the board means for someone who has never seen a serial monitor. */
export function hint(line: string): string | null {
  if (/\[SETUP\] No settings/i.test(line)) return 'The board has the program but no settings. Upload again.';
  if (/\[WIFI\] not connected/i.test(line)) return 'The board cannot join your Wi-Fi. It only sees 2.4 GHz networks. Check the name and password, capital letters included, then upload again.';
  if (/\[MQTT\] No certificate/i.test(line)) return 'The settings have no certificate for this broker. Tell the person who runs the server.';
  if (/\[MQTT\] failed/i.test(line)) return 'Wi-Fi works, but the message broker cannot be reached. A guest or company network may block it.';
  if (/brownout/i.test(line)) return 'The board does not get enough power. Use another cable or USB port and disconnect the relay.';
  return null;
}

/** MD5, as the boot program reports it. Only used to check that the flash holds what was sent. */
export function md5(data: Uint8Array): string {
  const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21], K = Int32Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) | 0);
  const len = data.length, buf = new Uint8Array(((len + 8) >> 6) * 64 + 64), v = new DataView(buf.buffer), h = new Int32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476]);
  buf.set(data); buf[len] = 0x80;
  v.setUint32(buf.length - 8, (len << 3) >>> 0, true); v.setUint32(buf.length - 4, Math.floor(len / 2 ** 29), true);
  const w = new Int32Array(16);
  for (let o = 0; o < buf.length; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = v.getInt32(o + i * 4, true);
    let [a, b, c, d] = h;
    for (let i = 0; i < 64; i++) {
      const r = i >> 4, f = r === 0 ? (b & c) | (~b & d) : r === 1 ? (d & b) | (~d & c) : r === 2 ? b ^ c ^ d : c ^ (b | ~d), g = r === 0 ? i : r === 1 ? (5 * i + 1) & 15 : r === 2 ? (3 * i + 5) & 15 : (7 * i) & 15;
      const t = (a + f + K[i] + w[g]) | 0, s = S[r * 4 + (i & 3)];
      a = d; d = c; c = b; b = (b + ((t << s) | (t >>> (32 - s)))) | 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d;
  }
  const out = new DataView(h.buffer);
  return [0, 4, 8, 12].map(i => { let s = ''; for (let k = 0; k < 4; k++) s += out.getUint8(i + k).toString(16).padStart(2, '0'); return s; }).join('');
}
