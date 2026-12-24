import { resolveMetric, sensorType, type SensorType } from './sensors.ts';

export interface ParsedReading { metric: string; value: number; recordedAt: Date | null }
export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

const MAX_PAYLOAD = 4096;
const TRUE_WORDS = new Set(['true', 'on', 'open', 'detected', 'yes', '1', 'leak', 'motion']);
const FALSE_WORDS = new Set(['false', 'off', 'closed', 'none', 'no', '0', 'dry', 'clear']);

function parseTimestamp(ts: unknown, now: Date): Date | null {
  if (typeof ts !== 'string' && typeof ts !== 'number') return null;
  const d = typeof ts === 'number' ? new Date(ts < 1e12 ? ts * 1000 : ts) : new Date(ts);
  if (Number.isNaN(d.getTime())) return null; // e.g. "uptime+1234ms" before NTP sync
  // Reject device clocks that are wildly wrong; the server receive time is used instead.
  if (Math.abs(d.getTime() - now.getTime()) > 24 * 3600 * 1000) return null;
  return d;
}

/** Coerce a raw value to a number for a given sensor type, validating its range. */
export function coerceValue(t: SensorType, raw: unknown): ParseResult<number> {
  if (t.kind === 'boolean') {
    if (typeof raw === 'boolean') return { ok: true, value: raw ? 1 : 0 };
    if (typeof raw === 'number' && (raw === 0 || raw === 1)) return { ok: true, value: raw };
    if (typeof raw === 'string') {
      const w = raw.trim().toLowerCase();
      if (TRUE_WORDS.has(w)) return { ok: true, value: 1 };
      if (FALSE_WORDS.has(w)) return { ok: true, value: 0 };
    }
    return { ok: false, error: `${t.metric}: expected a boolean state` };
  }
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return { ok: false, error: `${t.metric}: value is not a finite number` };
  if (t.range && (n < t.range[0] || n > t.range[1])) {
    return { ok: false, error: `${t.metric}: ${n} outside plausible range ${t.range[0]}..${t.range[1]}` };
  }
  return { ok: true, value: n };
}

/**
 * Parse a payload published on `<base>/<metric>`.
 * Accepted: `23.4`, `OPEN`, `{"v":23.4}`, `{"value":23.4,"ts":"2026-...Z"}`.
 */
export function parseMetricPayload(metric: string, payload: string, now = new Date()): ParseResult<ParsedReading> {
  const t = sensorType(metric);
  if (!t) return { ok: false, error: `Unknown metric "${metric}"` };
  if (payload.length > MAX_PAYLOAD) return { ok: false, error: 'Payload too large' };
  let raw: unknown = payload.trim();
  let ts: Date | null = null;
  if (typeof raw === 'string' && raw.startsWith('{')) {
    let obj: Record<string, unknown>;
    try { obj = JSON.parse(raw); } catch { return { ok: false, error: 'Malformed JSON' }; }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, error: 'JSON must be an object' };
    raw = 'v' in obj ? obj.v : 'value' in obj ? obj.value : undefined;
    if (raw === undefined) return { ok: false, error: 'JSON payload needs "v" or "value"' };
    ts = parseTimestamp(obj.ts ?? obj.t, now); // "t" = Unix seconds (signed messages)
  }
  const v = coerceValue(t, raw);
  if (!v.ok) return v;
  return { ok: true, value: { metric, value: v.value, recordedAt: ts } };
}

/**
 * Parse a legacy bundled telemetry JSON (`{"temp":23.1,"hum":41,"door":"closed",...}`) published on
 * `<base>/telemetry`. Unknown keys are ignored; invalid known keys are reported but don't drop the others.
 */
export function parseTelemetryBundle(payload: string, now = new Date()): ParseResult<{ readings: ParsedReading[]; rejected: string[] }> {
  if (payload.length > MAX_PAYLOAD) return { ok: false, error: 'Payload too large' };
  let obj: Record<string, unknown>;
  try { obj = JSON.parse(payload); } catch { return { ok: false, error: 'Malformed JSON' }; }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, error: 'JSON must be an object' };
  const ts = parseTimestamp(obj.ts ?? obj.t, now);
  const readings: ParsedReading[] = [];
  const rejected: string[] = [];
  for (const [key, raw] of Object.entries(obj)) {
    const t = resolveMetric(key);
    if (!t || raw === null) continue;
    const v = coerceValue(t, raw);
    if (v.ok) readings.push({ metric: t.metric, value: v.value, recordedAt: ts });
    else rejected.push(v.error);
  }
  return { ok: true, value: { readings, rejected } };
}

export interface DeviceEventPayload { type: string; severity: 'info' | 'warning' | 'critical'; message: string; data: Record<string, unknown> }

export function parseEventPayload(payload: string): ParseResult<DeviceEventPayload> {
  if (payload.length > MAX_PAYLOAD) return { ok: false, error: 'Payload too large' };
  let obj: Record<string, unknown>;
  try { obj = JSON.parse(payload); } catch { return { ok: false, error: 'Malformed JSON' }; }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, error: 'JSON must be an object' };
  const type = typeof obj.type === 'string' ? obj.type.slice(0, 48).replace(/[^a-z0-9_]/gi, '_') : 'event';
  const sev = String(obj.severity ?? 'info').toLowerCase();
  const severity = sev === 'critical' ? 'critical' : sev === 'warning' ? 'warning' : 'info';
  const message = typeof obj.detail === 'string' ? obj.detail.slice(0, 500) : typeof obj.message === 'string' ? obj.message.slice(0, 500) : '';
  return { ok: true, value: { type, severity, message, data: obj } };
}

export function parseStatusPayload(payload: string): 'online' | 'offline' | null {
  const p = payload.trim();
  let s = p.toLowerCase();
  if (p.startsWith('{')) {
    try { s = String(JSON.parse(p).state ?? '').toLowerCase(); } catch { return null; }
  }
  return s === 'online' ? 'online' : s === 'offline' ? 'offline' : null;
}
