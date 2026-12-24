/**
 * Compiles the platform's own firmware (firmware/echo-universal) for a chosen board and wiring, with arduino-cli.
 *
 * What a user chooses only reaches the compiler as known board names and whole pin numbers (see parseBuild/buildHeader), never
 * as text, and uploaded sketches are never compiled. Programs contain no secrets: Wi-Fi and keys are added in the browser.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardById, buildHeader, type DeviceBuild } from '@echo/shared';
import { config } from './config.ts';

const SKETCH = fileURLToPath(new URL('../../../firmware/echo-universal/echo-universal.ino', import.meta.url));
const TIMEOUT_MS = 40 * 60_000, MAX_WAITING = 6;
export const LIBRARIES = ['PubSubClient', 'DHT sensor library', 'Adafruit Unified Sensor', 'MFRC522', 'OneWire', 'DallasTemperature'];

export interface Segment { offset: number; file: string }
export interface Program { sha: string; chip: string; segments: Segment[]; settingsOffset: number; size: number }
export interface Job { id: string; board: string; state: 'waiting' | 'compiling' | 'done' | 'failed'; startedAt: number | null; error: string | null; program: Program | null; touched: number }

function findCli(): string | null {
  if (config.arduino.cli) return existsSync(config.arduino.cli) ? config.arduino.cli : null;
  const exe = process.platform === 'win32' ? 'arduino-cli.exe' : 'arduino-cli', inside = ['resources', 'app', 'lib', 'backend', 'resources', exe];
  const places = [join(config.arduino.dir, exe),
    ...[process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs'), process.env.ProgramFiles].filter((x): x is string => Boolean(x)).map(d => join(d, 'Arduino IDE', ...inside)),
    '/Applications/Arduino IDE.app/Contents/Resources/app/lib/backend/resources/arduino-cli',
    ...(process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':').filter(Boolean).map(d => join(d, exe))];
  return places.find(p => existsSync(p)) ?? null;
}

function run(cli: string, args: string[], timeoutMs: number): Promise<{ code: number | null; out: string }> {
  return new Promise(resolve => {
    // Only what the tools need: the server's own secrets are not in the environment of the compiler.
    const env: NodeJS.ProcessEnv = { ARDUINO_DIRECTORIES_USER: config.arduino.dir };
    for (const k of ['PATH', 'Path', 'SystemRoot', 'windir', 'ComSpec', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'ProgramFiles', 'LANG']) if (process.env[k]) env[k] = process.env[k];
    const p = spawn(cli, args, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const add = (b: Buffer) => { out = (out + b.toString('utf8')).slice(-200_000); };
    p.stdout.on('data', add); p.stderr.on('data', add);
    const t = setTimeout(() => p.kill(), timeoutMs);
    p.on('error', err => { clearTimeout(t); resolve({ code: -1, out: String(err.message) }); });
    p.on('close', code => { clearTimeout(t); resolve({ code, out }); });
  });
}

/** The data partition the settings go to, read from the compiled partition table itself. */
export function settingsPartition(table: Uint8Array): number | null {
  const v = new DataView(table.buffer, table.byteOffset, table.byteLength);
  for (let i = 0; i + 32 <= table.length && v.getUint16(i, true) === 0x50aa; i += 32) if (table[i + 2] === 1 && table[i + 3] === 0x82) return v.getUint32(i + 4, true);
  return null;
}

/** Compiler messages without the server's folders. */
export function cleanError(out: string): string {
  const lines = out.split(/\r?\n/).filter(l => /error|not found|not installed|overflow|too big/i.test(l)).slice(0, 6);
  return (lines.length ? lines : out.trim().split(/\r?\n/).slice(-3)).map(l => l.replace(/(?:[A-Za-z]:)?[\\/][^\s:"']*[\\/]/g, '')).join('\n').slice(0, 1200) || 'The compiler stopped without a message.';
}

export class Compiler {
  private jobs = new Map<string, Job>();
  private busy = false;
  private waiting: { job: Job; build: DeviceBuild }[] = [];
  private known: { at: number; v: { ready: boolean; boards: string[]; problem: string | null } } | null = null;

  /** Which boards can be compiled here, checked against what is really installed. */
  async status() {
    if (this.known && Date.now() - this.known.at < 60_000) return this.known.v;
    const cli = findCli();
    let v: { ready: boolean; boards: string[]; problem: string | null };
    if (!cli) v = { ready: false, boards: [], problem: 'The Arduino compiler was not found on the server. Install the Arduino IDE or set ARDUINO_CLI.' };
    else {
      const [cores, libs] = await Promise.all([run(cli, ['core', 'list', '--json'], 60_000), run(cli, ['lib', 'list', '--json'], 60_000)]);
      try {
        const have: string[] = (JSON.parse(cores.out.slice(cores.out.indexOf('{'))).platforms ?? []).map((p: { id: string }) => p.id);
        const names: string[] = (JSON.parse(libs.out.slice(libs.out.indexOf('{'))).installed_libraries ?? []).map((l: { library: { name: string } }) => l.library.name);
        const noLib = LIBRARIES.filter(l => !names.includes(l)), boards = have.filter(h => /^(esp32:esp32|esp8266:esp8266)$/.test(h));
        v = noLib.length ? { ready: false, boards: [], problem: `Missing Arduino libraries on the server: ${noLib.join(', ')}.` }
          : { ready: boards.length > 0, boards, problem: boards.length ? null : 'No ESP32 or ESP8266 board support is installed on the server.' };
      } catch { v = { ready: false, boards: [], problem: 'The Arduino compiler on the server did not answer.' }; }
    }
    this.known = { at: Date.now(), v };
    return v;
  }

  job(id: string) { const j = this.jobs.get(id) ?? null; if (j) j.touched = Date.now(); return j; }
  place(job: Job) { return this.waiting.findIndex(w => w.job === job) + 1; }

  async start(build: DeviceBuild): Promise<Job> {
    const board = boardById(build.board)!, header = buildHeader(build), source = await readFile(SKETCH);
    const sha = createHash('sha256').update(source).update(header).update(board.fqbn).digest('hex').slice(0, 32);
    for (const [k, j] of this.jobs) if (Date.now() - j.touched > 60 * 60_000 && (j.state === 'done' || j.state === 'failed')) this.jobs.delete(k);
    const same = this.jobs.get(sha);
    if (same && same.state !== 'failed') { same.touched = Date.now(); return same; }
    const job: Job = { id: sha, board: board.id, state: 'waiting', startedAt: null, error: null, program: null, touched: Date.now() };
    const done = await this.load(sha);
    if (done) { job.state = 'done'; job.program = done; this.jobs.set(sha, job); return job; }
    if (this.waiting.length >= MAX_WAITING) throw Object.assign(new Error('Several programs are being compiled right now. Try again in a minute.'), { statusCode: 429 });
    this.jobs.set(sha, job);
    this.waiting.push({ job, build });
    void this.next();
    return job;
  }

  private dir(sha: string) { return join(config.arduino.dir, 'programs', sha); }
  private async load(sha: string): Promise<Program | null> {
    try { return JSON.parse(await readFile(join(this.dir(sha), 'program.json'), 'utf8')) as Program; } catch { return null; }
  }
  read(p: Program, s: Segment) { return readFile(join(this.dir(p.sha), s.file)); }

  /** One compile at a time: it uses every processor core. */
  private async next(): Promise<void> {
    if (this.busy) return;
    const w = this.waiting.shift();
    if (!w) return;
    this.busy = true;
    w.job.state = 'compiling'; w.job.startedAt = Date.now();
    try { w.job.program = await this.compile(w.job.id, w.build); w.job.state = 'done'; }
    catch (err) { w.job.state = 'failed'; w.job.error = err instanceof Error ? err.message : 'Compiling failed.'; }
    w.job.touched = Date.now();
    this.busy = false;
    void this.next();
  }

  private async compile(sha: string, build: DeviceBuild): Promise<Program> {
    const cli = findCli(), board = boardById(build.board)!;
    if (!cli) throw new Error('The Arduino compiler was not found on the server.');
    // One work folder per board, so only what changed is compiled again.
    const work = join(config.arduino.dir, 'work', board.id), sketch = join(work, 'echo-universal'), out = join(work, 'build');
    await mkdir(sketch, { recursive: true });
    await cp(SKETCH, join(sketch, 'echo-universal.ino'));
    await writeFile(join(sketch, 'echo_build.h'), buildHeader(build));
    const r = await run(cli, ['compile', '--fqbn', board.fqbn, '--build-path', out, sketch], TIMEOUT_MS);
    if (r.code !== 0) throw new Error(cleanError(r.out));
    const tmp = `${this.dir(sha)}.part`, b = (f: string) => join(out, `echo-universal.ino.${f}`);
    await rm(tmp, { recursive: true, force: true });
    await mkdir(tmp, { recursive: true });
    const files: [number, string, string][] = [];
    let settingsOffset: number | null = 0x200000;            // ESP8266, 4 MB with 2 MB files: start of the file area
    if (board.chip === 'esp8266') files.push([0, b('bin'), 'app.bin']);
    else {
      settingsOffset = settingsPartition(await readFile(b('partitions.bin')));
      files.push([board.chip === 'esp32' ? 0x1000 : 0, b('bootloader.bin'), 'bootloader.bin'], [0x8000, b('partitions.bin'), 'partitions.bin'],
        [0xe000, join(out, 'boot_app0.bin'), 'boot_app0.bin'], [0x10000, b('bin'), 'app.bin']);
    }
    if (settingsOffset === null) throw new Error('This board has no room for the settings.');
    let size = 0;
    const segments: Segment[] = [];
    for (const [offset, from, file] of files) {
      const data = await readFile(from);
      if (offset < settingsOffset && offset + data.length > settingsOffset) throw new Error('The program is too big for this board.');
      size += data.length; segments.push({ offset, file });
      await writeFile(join(tmp, file), data);
    }
    const program: Program = { sha, chip: board.chip, segments, settingsOffset, size };
    await writeFile(join(tmp, 'program.json'), JSON.stringify(program));
    await rm(this.dir(sha), { recursive: true, force: true });
    await rename(tmp, this.dir(sha));                        // complete or not there at all
    return program;
  }
}
