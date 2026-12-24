/**
 * Data retrieval for the AI assistant. Every function takes the org id from the authenticated session
 * (never from the model) and filters every query by it. The model can only choose among these tools.
 */
import { formatValue, sensorType } from '@echo/shared';
import { db, must } from '../db.ts';
import type { ToolDef } from './groq.ts';
import { BADGE_EVENT_TYPES, badgeRecord, presenceAt, responsibleAt, type BadgeRecord } from '@echo/shared';

const clampHours = (h: unknown, d = 24) => Math.min(Math.max(Number(h) || d, 1), 24 * 30);
const iso = (ms: number) => new Date(ms).toISOString();
const round = (v: number | null | undefined, n = 2) => (v === null || v === undefined ? null : Math.round(v * 10 ** n) / 10 ** n);

export async function devicesIndex(orgId: string) {
  const [devices, rooms] = await Promise.all([
    db().from('devices').select('id, name, slug, room_id, connection, health, last_seen_at, topic_base, offline_after_s').eq('org_id', orgId),
    db().from('rooms').select('id, name, slug').eq('org_id', orgId)
  ]);
  const roomList = must(rooms, 'rooms') ?? [];
  const roomById = new Map<string, any>(roomList.map((r: any) => [r.id, r]));
  return { devices: (must(devices, 'devices') ?? []) as any[], rooms: roomList as any[], roomById };
}

function matchDevice(list: any[], q?: string) {
  if (!q) return null;
  const s = q.trim().toLowerCase();
  return list.find(d => d.id === q || d.slug === s || d.name.toLowerCase() === s) ?? list.find(d => d.name.toLowerCase().includes(s)) ?? null;
}
/** Bucket rows from the telemetry_series RPC, labelled with their explicit window (start and end), not only the start. */
export function labelBuckets(rows: any[], from: string, to: string, buckets: number) {
  const width = (Date.parse(to) - Date.parse(from)) / buckets;
  return rows.map(p => ({ bucket_start: p.bucket, bucket_end: new Date(Date.parse(p.bucket) + width).toISOString(),
    avg: round(p.avg_value), min: round(p.min_value), max: round(p.max_value), samples: p.samples }));
}

function matchRoom(list: any[], q?: string) {
  if (!q) return null;
  const s = q.trim().toLowerCase();
  return list.find(r => r.id === q || r.slug === s || r.name.toLowerCase() === s) ?? list.find(r => r.name.toLowerCase().includes(s)) ?? null;
}

/**
 * Groq validates tool arguments against the schema, and some models send `null` for parameters they don't use.
 * Every optional parameter therefore also accepts null (runTool treats null like "not given").
 */
function nullableOptionals(tools: ToolDef[]): ToolDef[] {
  return tools.map(t => {
    const p = t.function.parameters as { properties: Record<string, { type: string }>; required?: string[] };
    const properties = Object.fromEntries(Object.entries(p.properties).map(([k, v]) =>
      [k, p.required?.includes(k) ? v : { ...v, type: [v.type, 'null'] }]));
    return { ...t, function: { ...t.function, parameters: { ...p, properties } } };
  });
}

export const TOOLS: ToolDef[] = nullableOptionals([
  { type: 'function', function: { name: 'infrastructure_overview', description: 'Rooms, device counts, online/offline counts, device health and open incident counts.', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'list_devices', description: 'Devices with connection state, health, last seen time and latest sensor values. Optionally filter by room name.', parameters: { type: 'object', properties: { room: { type: 'string' } } } } },
  { type: 'function', function: { name: 'sensor_statistics', description: 'Per-sensor statistics (samples, min, max, average, standard deviation, coefficient of variation) over the last N hours. Use to compare stability or find unusual readings.', parameters: { type: 'object', properties: { hours: { type: 'number' }, device: { type: 'string' }, room: { type: 'string' }, metric: { type: 'string', description: 'temp, humidity, gas, leak, current, vibration, motion, door' } } } } },
  { type: 'function', function: { name: 'telemetry_series', description: 'Time-bucketed averages/min/max of one sensor for trend analysis.', parameters: { type: 'object', properties: { device: { type: 'string' }, metric: { type: 'string' }, hours: { type: 'number' } }, required: ['device', 'metric'] } } },
  { type: 'function', function: { name: 'list_incidents', description: 'Incidents (alerts). status: open (= not resolved, includes acknowledged) | unacknowledged | acknowledged | resolved | any (default).', parameters: { type: 'object', properties: { status: { type: 'string' }, hours: { type: 'number' }, device: { type: 'string' }, room: { type: 'string' } } } } },
  { type: 'function', function: { name: 'device_events', description: 'Device events: connections, disconnections, offline timeouts, firmware events, invalid payloads.', parameters: { type: 'object', properties: { hours: { type: 'number' }, device: { type: 'string' }, type: { type: 'string' } } } } },
  { type: 'function', function: { name: 'access_log', description: 'Badge (NFC) entries and exits per room: who entered or left and when, who is inside now, and who was inside / last entered at a given time (use for "who was in the room when X happened"). Being in a room is a lead to check: never state that someone caused or is responsible for something because of it.', parameters: { type: 'object', properties: { hours: { type: 'number' }, room: { type: 'string' }, at: { type: 'string', description: 'ISO time to find who was near at (e.g. an incident opened_at)' } } } } },
  { type: 'function', function: { name: 'alert_rules', description: 'Configured thresholds for sensors.', parameters: { type: 'object', properties: { device: { type: 'string' } } } } }
]);

export async function runTool(orgId: string, name: string, rawArgs: Record<string, any>): Promise<unknown> {
  // null / empty values mean "not given" (models often send them for unused optional parameters)
  const args: Record<string, any> = Object.fromEntries(Object.entries(rawArgs ?? {}).filter(([, v]) => v !== null && v !== undefined && v !== ''));
  const idx = await devicesIndex(orgId);
  const now = Date.now();
  const roomName = (id: string | null) => (id ? idx.roomById.get(id)?.name ?? null : null);

  switch (name) {
    case 'infrastructure_overview': {
      const inc = must(await db().from('incidents').select('room_id, device_id, severity, status').eq('org_id', orgId).neq('status', 'resolved'), 'incidents') ?? [];
      return {
        generated_at: iso(now),
        totals: {
          rooms: idx.rooms.length, devices: idx.devices.length,
          online: idx.devices.filter(d => d.connection === 'online').length,
          offline: idx.devices.filter(d => d.connection === 'offline').length,
          never_connected: idx.devices.filter(d => d.connection === 'never_connected').length,
          open_incidents: inc.length, critical_incidents: inc.filter((i: any) => i.severity === 'critical').length
        },
        rooms: [...idx.rooms, { id: null, name: '(no room)' }].map(r => {
          const ds = idx.devices.filter(d => d.room_id === r.id);
          return { room: r.name, devices: ds.length, online: ds.filter(d => d.connection === 'online').length,
            warning: ds.filter(d => d.health === 'warning').length, critical: ds.filter(d => d.health === 'critical').length,
            open_incidents: inc.filter((i: any) => i.room_id === r.id).length };
        }).filter(r => r.devices > 0 || r.room !== '(no room)')
      };
    }
    case 'list_devices': {
      const room = matchRoom(idx.rooms, args.room);
      if (args.room && !room) return { error: `No room matches "${args.room}"`, rooms: idx.rooms.map(r => r.name) };
      const ds = room ? idx.devices.filter(d => d.room_id === room.id) : idx.devices;
      const sensors = must(await db().from('sensors').select('device_id, metric, last_value, last_at, severity, enabled').eq('org_id', orgId), 'sensors') ?? [];
      return ds.slice(0, 60).map(d => ({
        device: d.name, room: roomName(d.room_id), connection: d.connection, health: d.health, last_seen: d.last_seen_at,
        sensors: sensors.filter((s: any) => s.device_id === d.id && s.enabled).map((s: any) => ({
          metric: s.metric, latest: formatValue(s.metric, s.last_value), measured_at: s.last_at, severity: s.severity,
          calibrated: sensorType(s.metric)?.calibrated ?? true }))
      }));
    }
    case 'sensor_statistics': {
      const hours = clampHours(args.hours);
      // `end` (ISO) lets reports compute stats for a past window; the window length stays clamped.
      const endMs = typeof args.end === 'string' && Number.isFinite(Date.parse(args.end)) ? Math.min(now, Date.parse(args.end)) : now;
      const startMs = endMs - hours * 3600_000;
      const rows = must(await db().rpc('sensor_stats', { p_org: orgId, p_from: iso(startMs), p_to: iso(endMs) }), 'stats') ?? [];
      const dev = matchDevice(idx.devices, args.device);
      const room = matchRoom(idx.rooms, args.room);
      return {
        window: { from: iso(startMs), to: iso(endMs), hours },
        sensors: (rows as any[])
          .filter(r => (!dev || r.device_id === dev.id) && (!args.metric || r.metric === args.metric)
            && (!room || idx.devices.find(d => d.id === r.device_id)?.room_id === room.id))
          .map(r => {
            const d = idx.devices.find(x => x.id === r.device_id);
            return { device: d?.name, room: roomName(d?.room_id), metric: r.metric, unit: sensorType(r.metric)?.unit ?? '',
              calibrated: sensorType(r.metric)?.calibrated ?? true, samples: r.samples, min: round(r.min_value), max: round(r.max_value),
              avg: round(r.avg_value), stddev: round(r.stddev_value, 3),
              coefficient_of_variation: r.avg_value ? round(Math.abs(r.stddev_value / r.avg_value), 3) : null, first: r.first_at, last: r.last_at };
          })
          .sort((a, b) => (b.coefficient_of_variation ?? 0) - (a.coefficient_of_variation ?? 0))
          .slice(0, 80)
      };
    }
    case 'telemetry_series': {
      const dev = matchDevice(idx.devices, args.device);
      if (!dev) return { error: `No device matches "${args.device}"`, devices: idx.devices.map(d => d.name) };
      const s = must(await db().from('sensors').select('id, metric').eq('device_id', dev.id).eq('metric', String(args.metric)).maybeSingle(), 'sensor');
      if (!s) return { error: `${dev.name} has no "${args.metric}" sensor` };
      const hours = clampHours(args.hours);
      const pts = must(await db().rpc('telemetry_series', { p_sensor: s.id, p_from: iso(now - hours * 3600_000), p_to: iso(now), p_buckets: 48 }), 'series') ?? [];
      return { device: dev.name, metric: s.metric, unit: sensorType(s.metric)?.unit ?? '', hours,
        note: 'Each point aggregates the samples between bucket_start and bucket_end; samples may lie anywhere inside that window.',
        points: labelBuckets(pts as any[], iso(now - hours * 3600_000), iso(now), 48) };
    }
    case 'list_incidents': {
      const hours = clampHours(args.hours, 24 * 7);
      let q = db().from('incidents').select('id, title, detail, kind, severity, peak_severity, status, device_id, room_id, opened_at, last_seen_at, condition_cleared_at, acknowledged_at, resolved_at, resolution_note, first_value, peak_value, last_value, occurrences')
        .eq('org_id', orgId).gte('last_seen_at', iso(now - hours * 3600_000)).order('opened_at', { ascending: false }).limit(50);
      const st = String(args.status ?? 'any');
      // 'open' as people use it = not resolved (acknowledged incidents are still ongoing).
      if (st === 'open' || st === 'unresolved' || st === 'active') q = q.neq('status', 'resolved');
      else if (st === 'unacknowledged') q = q.eq('status', 'open');
      else if (st === 'acknowledged' || st === 'resolved') q = q.eq('status', st);
      const dev = matchDevice(idx.devices, args.device);
      if (dev) q = q.eq('device_id', dev.id);
      const room = matchRoom(idx.rooms, args.room);
      if (room) q = q.eq('room_id', room.id);
      return (must(await q, 'incidents') ?? []).map((i: any) => ({ ...i, device: idx.devices.find(d => d.id === i.device_id)?.name, room: roomName(i.room_id), device_id: undefined, room_id: undefined }));
    }
    case 'device_events': {
      const hours = clampHours(args.hours);
      let q = db().from('device_events').select('device_id, type, severity, message, occurred_at').eq('org_id', orgId)
        .gte('occurred_at', iso(now - hours * 3600_000)).order('occurred_at', { ascending: false }).limit(80);
      const dev = matchDevice(idx.devices, args.device);
      if (dev) q = q.eq('device_id', dev.id);
      if (args.type) q = q.eq('type', String(args.type).slice(0, 48));
      return (must(await q, 'events') ?? []).map((e: any) => ({ ...e, device: idx.devices.find(d => d.id === e.device_id)?.name, device_id: undefined }));
    }
    case 'access_log': {
      const hours = clampHours(args.hours, 24 * 7);
      let q = db().from('device_events').select('type, data, occurred_at').eq('org_id', orgId).in('type', [...BADGE_EVENT_TYPES])
        .gte('occurred_at', iso(now - hours * 3600_000)).order('occurred_at', { ascending: false }).limit(300);
      const room = matchRoom(idx.rooms, args.room);
      if (room) q = q.eq('data->>room_id', room.id);
      const recs: BadgeRecord[] = ((must(await q, 'access log') ?? []) as { type: string; data: Record<string, unknown>; occurred_at: string }[]).map(badgeRecord).filter((r): r is BadgeRecord => r !== null);
      const at = typeof args.at === 'string' && !Number.isNaN(Date.parse(args.at)) ? args.at : null;
      const rooms = room ? [room] : idx.rooms;
      return {
        entries: recs.slice(0, 80).map(r => ({ time: r.at, person: r.person ?? `unknown badge ${r.uid}`, action: r.direction === 'in' ? 'entered' : r.direction === 'out' ? 'left' : r.direction === 'denied' ? 'was refused (no permission for this room)' : 'unknown badge scanned', room: roomName(r.roomId) })),
        rooms: rooms.map(rm => {
          const p = presenceAt(recs, rm.id);
          const resp = at ? responsibleAt(recs, rm.id, at) : null;
          return { room: rm.name, inside_now: p.inside.map(x => x.person), last_entered: p.lastEntry ? { person: p.lastEntry.person, at: p.lastEntry.at } : null,
            ...(resp ? { near_at: { note: 'Being near is a lead to check, not proof of who caused something.', at, person: resp.person?.person ?? null, entered_at: resp.person?.at ?? null, still_inside: resp.stillInside, inside: resp.inside.map(x => x.person) } } : {}) };
        })
      };
    }
    case 'alert_rules': {
      const sensors = must(await db().from('sensors').select('id, device_id, metric').eq('org_id', orgId), 'sensors') ?? [];
      const rules = must(await db().from('alert_rules').select('*').eq('org_id', orgId), 'rules') ?? [];
      const dev = matchDevice(idx.devices, args.device);
      return (rules as any[]).map(r => {
        const s = (sensors as any[]).find(x => x.id === r.sensor_id);
        return { device: idx.devices.find(d => d.id === s?.device_id)?.name, metric: s?.metric, enabled: r.enabled, warn_high: r.warn_high, crit_high: r.crit_high,
          warn_low: r.warn_low, crit_low: r.crit_low, hysteresis: r.hysteresis, max_delta_per_min: r.max_delta_per_min, cooldown_s: r.cooldown_s, _device_id: s?.device_id };
      }).filter(r => !dev || r._device_id === dev.id).map(({ _device_id, ...r }) => r);
    }
    default:
      return { error: `Unknown tool ${name}` };
  }
}
