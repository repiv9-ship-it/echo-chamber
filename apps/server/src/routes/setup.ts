/** Device setup assistant: save how a device is built, compile its program, switch its outputs. */
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { boardById, buildActuators, buildHeader, buildMetrics, checkBuild, parseBuild, sensorType, type BuildPart } from '@echo/shared';
import { audit, HttpError, requireOwned, requireUser } from '../auth.ts';
import { Compiler } from '../compiler.ts';
import { firmwareFile } from '../root.ts';
import { db, must, tableMissing } from '../db.ts';
import type { DeviceLink } from '../device-cache.ts';

type Device = { id: string; org_id: string; name: string; topic_base: string; connection: string; last_seen_at: string | null };
const COLS = 'id, org_id, name, topic_base, connection, last_seen_at';
const idOf = (req: { params: unknown }) => (req.params as { id: string }).id;
const NEEDS_UPDATE = 'The database needs the update 20261223120000_device_setup_and_security.sql first (Supabase → SQL Editor).';

export function setupRoutes(app: FastifyInstance, link: DeviceLink) {
  const compiler = new Compiler();
  const saved = async (deviceId: string) => {
    const r = await db().from('device_configs').select('*').eq('device_id', deviceId).maybeSingle();
    if (tableMissing(r.error)) throw new HttpError(503, NEEDS_UPDATE, 'database_update');
    return must<{ board: string; parts: BuildPart[]; telemetry_ms: number; uploaded_at: string | null; build_sha: string | null } | null>(r, 'device setup');
  };

  app.get('/api/toolchain', async req => { await requireUser(req); return compiler.status(); });

  app.put('/api/devices/:id/build', async req => {
    const user = await requireUser(req), device = await requireOwned<Device>(user.id, 'devices', idOf(req), COLS, true);
    const build = parseBuild(req.body);
    if (!build) throw new HttpError(400, 'This board or wiring is not supported.');
    const bad = checkBuild(build).filter(c => c.level === 'error');
    if (bad.length) throw new HttpError(400, bad.map(c => c.text).join(' '));
    const before = await saved(device.id);
    must(await db().from('device_configs').upsert({ device_id: device.id, org_id: device.org_id, board: build.board, parts: build.parts, telemetry_ms: build.telemetryMs, updated_by: user.id }), 'save setup');
    must(await db().from('devices').update({ hardware: boardById(build.board)!.name }).eq('id', device.id), 'device board');
    const metrics = buildMetrics(build);
    if (metrics.length) must(await db().from('sensors').upsert(metrics.map(m => ({ org_id: device.org_id, device_id: device.id, metric: m, label: sensorType(m)!.label })), { onConflict: 'device_id,metric', ignoreDuplicates: true }), 'sensors');
    await link.invalidate(device.id);
    const same = before && before.board === build.board && before.telemetry_ms === build.telemetryMs && JSON.stringify(sortKeys(before.parts)) === JSON.stringify(sortKeys(build.parts));
    if (!same) await audit(device.org_id, user.id, 'device_config_changed', 'device', device.id, { name: device.name, board: build.board, parts: build.parts.map(p => p.part), previous_board: before?.board ?? null });
    return { build, metrics };
  });

  // Starts compiling the saved setup (or finds the finished program). Poll the job until it is done.
  app.post('/api/devices/:id/program', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async req => {
    const user = await requireUser(req), device = await requireOwned<Device>(user.id, 'devices', idOf(req), COLS, true);
    const row = await saved(device.id), build = row && parseBuild({ board: row.board, parts: row.parts, telemetryMs: row.telemetry_ms });
    if (!build) throw new HttpError(400, 'Choose the board and the wiring first.');
    const st = await compiler.status(), core = boardById(build.board)!.fqbn.split(':').slice(0, 2).join(':');
    if (!st.ready || !st.boards.includes(core)) throw new HttpError(503, st.problem ?? `Support for this board (${core}) is not installed on the server.`, 'no_compiler');
    return { job: (await compiler.start(build)).id };
  });

  app.get('/api/devices/:id/program/:job', async req => {
    const user = await requireUser(req);
    await requireOwned<Device>(user.id, 'devices', idOf(req), COLS, true);
    const job = compiler.job((req.params as { job: string }).job);
    if (!job) throw new HttpError(404, 'This program is not known any more. Compile it again.');
    const base = { state: job.state, place: compiler.place(job), seconds: job.startedAt ? Math.round((Date.now() - job.startedAt) / 1000) : 0, error: job.error };
    if (job.state !== 'done' || !job.program) return base;
    const p = job.program;
    return { ...base, program: { sha: p.sha, chip: p.chip, size: p.size, settingsOffset: p.settingsOffset,
      segments: await Promise.all(p.segments.map(async s => ({ offset: s.offset, name: s.file, data: (await compiler.read(p, s)).toString('base64') }))) } };
  });

  // Source files for the Arduino IDE. No secrets: the browser adds echo_config.h itself.
  app.get('/api/devices/:id/source', async req => {
    const user = await requireUser(req), device = await requireOwned<Device>(user.id, 'devices', idOf(req), COLS, true);
    const row = await saved(device.id), build = row && parseBuild({ board: row.board, parts: row.parts, telemetryMs: row.telemetry_ms });
    if (!build) throw new HttpError(400, 'Choose the board and the wiring first.');
    return { files: [{ name: 'echo-universal.ino', content: await readFile(firmwareFile('echo-universal/echo-universal.ino'), 'utf8') }, { name: 'echo_build.h', content: buildHeader(build) }] };
  });

  app.post('/api/devices/:id/build/uploaded', async req => {
    const user = await requireUser(req), device = await requireOwned<Device>(user.id, 'devices', idOf(req), COLS, true);
    const { sha } = z.object({ sha: z.string().regex(/^[0-9a-f]{32}$/).nullable().default(null) }).parse(req.body ?? {});
    if (!await saved(device.id)) throw new HttpError(400, 'Choose the board and the wiring first.');
    const at = new Date().toISOString();
    must(await db().from('device_configs').update({ uploaded_at: at, build_sha: sha, verified_at: null }).eq('device_id', device.id), 'mark uploaded');
    await audit(device.org_id, user.id, 'device_program_uploaded', 'device', device.id, { name: device.name, program: sha });
    return { uploadedAt: at };
  });

  // The server decides whether a device works: from what it received itself, not from what the page says.
  app.post('/api/devices/:id/build/verify', async req => {
    const user = await requireUser(req), device = await requireOwned<Device>(user.id, 'devices', idOf(req), COLS, true);
    const row = await saved(device.id);
    if (!row) throw new HttpError(400, 'Choose the board and the wiring first.');
    const since = row.uploaded_at ?? new Date(Date.now() - 10 * 60_000).toISOString();
    const [sensors, events] = await Promise.all([
      db().from('sensors').select('metric, last_value, last_at').eq('device_id', device.id),
      db().from('device_events').select('type, message, occurred_at').eq('device_id', device.id).gte('occurred_at', since).order('occurred_at', { ascending: false }).limit(50)
    ]);
    const ev = must<{ type: string; message: string | null; occurred_at: string }[]>(events, 'events') ?? [];
    const metrics = buildMetrics({ board: row.board, parts: row.parts, telemetryMs: row.telemetry_ms });
    const values = must<{ metric: string; last_value: number | null; last_at: string | null }[]>(sensors, 'sensors') ?? [];
    const received = values.filter(s => metrics.includes(s.metric) && s.last_at && s.last_at > since);
    const online = device.connection === 'online' && Boolean(device.last_seen_at && device.last_seen_at > since);
    const ok = online && metrics.every(m => received.some(r => r.metric === m));
    if (ok) must(await db().from('device_configs').update({ verified_at: new Date().toISOString() }).eq('device_id', device.id).is('verified_at', null), 'mark verified');
    const status = link.status() as { connected?: boolean };
    return { ok, online, lastSeen: device.last_seen_at, since, server: status.connected !== false, metrics, received, missing: metrics.filter(m => !received.some(r => r.metric === m)),
      faults: ev.filter(e => e.type === 'sensor_fault').map(e => e.message), rejected: ev.find(e => e.type === 'invalid_payload')?.message ?? null };
  });

  app.post('/api/devices/:id/commands', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async req => {
    const user = await requireUser(req), device = await requireOwned<Device>(user.id, 'devices', idOf(req), COLS, true);
    const body = z.object({ output: z.enum(['relay', 'led', 'buzzer']), on: z.boolean() }).parse(req.body);
    const row = await saved(device.id);
    if (!row || !buildActuators(row.parts).includes(body.output)) throw new HttpError(400, 'This device has no such output.');
    if (device.connection !== 'online') throw new HttpError(409, `${device.name} is offline. The command was not sent.`);
    const id = randomUUID();
    try { await link.sendCommand(device.topic_base, { id, output: body.output, on: body.on }, device.id); }
    catch { throw new HttpError(503, 'The command could not be sent: the platform is not connected to the message broker.'); }
    await audit(device.org_id, user.id, 'command_sent', 'device', device.id, { name: device.name, output: body.output, on: body.on, command: id });
    return { id }; // the device confirms with a command_done event that carries this id
  });
}

/** Postgres does not keep the order of keys in jsonb. */
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, sortKeys(x)]));
  return v;
}
