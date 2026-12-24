import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { settingsBlob, SETTINGS_SIZE } from '@echo/shared';
import { explain, flash, hint, md5, type FlashStep, type Program } from './flash';
import { zip } from './zip';

/**
 * A pretend ESP32 on the other end of the USB cable. It speaks the boot program's real protocol (SLIP frames, sync,
 * registers, RAM upload, compressed flash writes, checksums), so the whole upload runs except the electronics.
 */
class FakeBoard {
  memory = new Uint8Array(4 << 20).fill(0xff);
  opened = 0; closed = 0; breakWrite = false; dead = false; resets = 0;
  private out!: ReadableStreamDefaultController<Uint8Array>;
  private frame: number[] = []; private inFrame = false; private esc = false;
  private job: { offset: number; size: number; parts: Uint8Array[] } | null = null;
  readable: ReadableStream<Uint8Array> | null = null; writable: WritableStream<Uint8Array> | null = null;
  constructor(private chipId: number, private magic: number) {}
  getInfo() { return { usbVendorId: 0x10c4, usbProductId: 0xea60 }; }
  addEventListener() {} removeEventListener() {}
  async open() {
    this.opened++;
    this.readable = new ReadableStream({ start: c => { this.out = c; } });
    this.writable = new WritableStream({ write: b => { for (const x of b) this.byte(x); } });
  }
  async close() { this.closed++; this.readable = this.writable = null; }
  async setSignals(s: { requestToSend?: boolean }) { if (s.requestToSend) this.resets++; }
  async getSignals() { return {}; }
  private byte(b: number) {
    if (b === 0xc0) { if (this.inFrame && this.frame.length) { this.command(Uint8Array.from(this.frame)); this.inFrame = false; } else this.inFrame = true; this.frame = []; return; }
    if (this.esc) { this.frame.push(b === 0xdc ? 0xc0 : 0xdb); this.esc = false; } else if (b === 0xdb) this.esc = true; else this.frame.push(b);
  }
  private send(p: number[]) { this.out.enqueue(Uint8Array.from([0xc0, ...p.flatMap(b => (b === 0xc0 ? [0xdb, 0xdc] : b === 0xdb ? [0xdb, 0xdd] : [b])), 0xc0])); }
  private reply(op: number, value = 0, data: number[] = []) {
    const status = this.stub ? [0, 0] : [0, 0, 0, 0], body = [...data, ...status], v = [0, 8, 16, 24].map(s => (value >>> s) & 255);
    this.send([1, op, body.length & 255, body.length >> 8, ...v, ...body]);
  }
  private stub = false;
  private command(f: Uint8Array) {
    if (this.dead || f[0] !== 0) return;
    const op = f[1], v = new DataView(f.buffer, 8), u = (i: number) => v.getUint32(i * 4, true), data = f.slice(8);
    if (op === 0x08) { for (let i = 0; i < 8; i++) this.reply(op); return; }                                    // sync
    if (op === 0x0a) { this.reply(op, u(0) === 0x40001000 ? this.magic : 0); return; }                          // read register
    if (op === 0x14) { if (this.chipId === 0) { this.send([1, op, 2, 0, 0, 0, 0, 0, 1, 5]); return; } this.reply(op, 0, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, this.chipId, 0, 0, 0, 0, 0, 0, 0]); return; }
    if (op === 0x06) { this.reply(op); if (u(1)) { this.stub = true; this.send([...'OHAI'].map(c => c.charCodeAt(0))); } return; }   // run what is in memory
    if (op === 0x10) this.job = { size: u(0), offset: u(3), parts: [] };
    if (op === 0x11) this.job!.parts.push(data.slice(16, 16 + u(0)));
    if (op === 0x13) {                                                                                          // checksum of the flash
      if (this.job) this.finish();
      const h = createHash('md5').update(this.memory.subarray(u(0), u(0) + u(1))).digest();
      this.reply(op, 0, [...h]); return;
    }
    this.reply(op);
  }
  private finish() {
    const j = this.job!, all = Buffer.concat(j.parts);
    if (!all.length) return;
    const raw = inflateSync(all);
    if (this.breakWrite) raw[5] ^= 1;
    this.memory.set(raw.subarray(0, j.size), j.offset);
    this.job = null;
  }
}
const app = Uint8Array.from({ length: 70_001 }, (_, i) => (i * 7 + (i >> 5)) & 255), boot = Uint8Array.from({ length: 5000 }, (_, i) => (i * 13) & 255);
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const program: Program = { sha: 'x', chip: 'esp32', size: app.length + boot.length, settingsOffset: 0x290000, segments: [{ offset: 0x1000, name: 'bootloader.bin', data: b64(boot) }, { offset: 0x10000, name: 'app.bin', data: b64(app) }] };
const settings = settingsBlob({ id: 'i', user: 'u', host: 'h', port: 8883, tls: true, base: 'echo/a/b/c', key: 'k', ssid: 'Café', wifi: 'p"w' });
const ESP32 = () => new FakeBoard(0, 0x00f01d83), run = (b: FakeBoard, onStep: (s: FlashStep) => void = () => {}) => flash(b as unknown as SerialPort, program, settings, { onStep, onLog: () => {}, baud: 115_200 });

describe('uploading over USB', () => {
  beforeAll(() => { vi.stubGlobal('window', globalThis); });
  afterAll(() => { vi.unstubAllGlobals(); });
  it('writes program and settings to their places, checks them and restarts the board', async () => {
    const b = ESP32(), steps: FlashStep[] = [];
    await run(b, s => steps.push(s));
    expect(Buffer.from(b.memory.subarray(0x1000, 0x1000 + boot.length)).equals(Buffer.from(boot))).toBe(true);
    expect(Buffer.from(b.memory.subarray(0x10000, 0x10000 + app.length)).equals(Buffer.from(app))).toBe(true);
    expect(Buffer.from(b.memory.subarray(0x290000, 0x290000 + SETTINGS_SIZE)).equals(Buffer.from(settings))).toBe(true);
    expect(b.memory[0x290000 + SETTINGS_SIZE]).toBe(0xff);
    expect(steps[0]).toEqual({ at: 'connect' }); expect(steps.at(-1)).toEqual({ at: 'restart' });
    const pc = steps.flatMap(s => (s.at === 'write' ? [s.percent] : [])); expect(pc.at(-1)).toBe(100); expect([...pc].sort((a, c) => a - c)).toEqual(pc);
    expect(b.closed).toBe(b.opened);                                              // the port is free again
  }, 30_000);
  it('notices when the flash does not hold what was sent', async () => {
    const b = ESP32(); b.breakWrite = true;
    await expect(run(b)).rejects.toThrow(/does not match/); expect(b.closed).toBe(b.opened);
  }, 30_000);
  it('refuses a program made for another chip before writing anything', async () => {
    const b = new FakeBoard(9, 9);
    await expect(run(b)).rejects.toThrow(/ESP32-S3 board.*made for an ESP32\b/);
    expect(b.memory.every(x => x === 0xff)).toBe(true);
  }, 30_000);
  it('explains a board that does not answer', async () => {
    const b = ESP32(); b.dead = true;
    await expect(run(b)).rejects.toThrow(/does not answer.*upload mode/); expect(b.closed).toBe(b.opened);
  }, 60_000);
  it('computes the same checksums as everyone else', () => {
    for (const n of [0, 1, 55, 56, 63, 64, 65, 5000]) { const d = app.subarray(0, n); expect(md5(d)).toBe(createHash('md5').update(d).digest('hex')); }
  });
  it('puts problems into words', () => {
    expect(explain(new Error("Failed to execute 'open' on 'SerialPort': Failed to open serial port."))).toMatch(/Another program/);
    expect(hint('[WIFI] not connected (status 6). Check the name')).toMatch(/2.4 GHz/); expect(hint('[DATA] temp 21')).toBeNull();
  });
  it('makes a ZIP that other programs can open', async () => {
    const f = join(mkdtempSync(join(tmpdir(), 'echo-zip-')), 'a.zip'), files = [{ name: 'echo-universal/a.ino', content: 'void setup() {}\n' }, { name: 'echo-universal/é.h', content: '// ü' }];
    writeFileSync(f, Buffer.from(await zip(files).arrayBuffer()));
    const out = execFileSync('python', ['-I', '-c', 'import zipfile,sys,json;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print(json.dumps({n:z.read(n).decode() for n in z.namelist()}))', f]).toString();
    expect(JSON.parse(out)).toEqual(Object.fromEntries(files.map(x => [x.name, x.content])));
  });
});
