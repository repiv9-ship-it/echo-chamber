/**
 * Access hours for a door: when the room is expected to be accessible. A door opening outside these hours is an alert.
 * Stored in the door sensor's alert rule (alert_rules.notify.schedule).
 */
export interface AccessSchedule {
  enabled: boolean;
  /** IANA time zone, e.g. "Europe/Paris" */
  tz: string;
  /** Days the room is accessible, 0 = Sunday … 6 = Saturday */
  days: number[];
  /** "HH:MM" local time; end < start means the window crosses midnight */
  start: string;
  end: string;
  severity: 'warning' | 'critical';
}

export const DEFAULT_SCHEDULE: AccessSchedule = { enabled: false, tz: 'UTC', days: [1, 2, 3, 4, 5], start: '08:00', end: '18:00', severity: 'critical' };
const HM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function parseSchedule(v: unknown): AccessSchedule | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.start !== 'string' || typeof o.end !== 'string' || !HM.test(o.start) || !HM.test(o.end)) return null;
  const days = Array.isArray(o.days) ? o.days.filter((d): d is number => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6) : [];
  let tz = typeof o.tz === 'string' ? o.tz : 'UTC';
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); } catch { tz = 'UTC'; }
  return { enabled: o.enabled === true, tz, days: [...new Set(days)].sort(), start: o.start, end: o.end, severity: o.severity === 'warning' ? 'warning' : 'critical' };
}

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function localParts(at: Date, tz: string) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  const get = (t: string) => p.find(x => x.type === t)?.value ?? '0';
  return { day: DAY.indexOf(get('weekday')), minutes: Number(get('hour')) * 60 + Number(get('minute')) };
}
const mins = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3));

/** True when `at` falls inside the access hours. A window crossing midnight belongs to the day it starts. */
export function withinSchedule(s: AccessSchedule, at: Date): boolean {
  const { day, minutes } = localParts(at, s.tz);
  const a = mins(s.start), b = mins(s.end);
  if (a === b) return s.days.includes(day); // whole day
  if (a < b) return s.days.includes(day) && minutes >= a && minutes < b;
  return (s.days.includes(day) && minutes >= a) || (s.days.includes((day + 6) % 7) && minutes < b);
}

export function describeSchedule(s: AccessSchedule): string {
  if (!s.enabled) return 'No access hours (door alerts only from thresholds)';
  const days = s.days.length === 7 ? 'every day' : s.days.join(',') === '1,2,3,4,5' ? 'Mon–Fri' : s.days.map(d => DAY[d]).join(', ');
  return `Accessible ${days}, ${s.start}–${s.end} (${s.tz})`;
}
