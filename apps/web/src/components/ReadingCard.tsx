import type { AlertRule, Sensor } from '../lib/types';
import { formatValue, metricLabel, sensorType, timeAgo } from '../lib/format';
import { Icon } from './icons';

const METRIC_ICON: Record<string, string> = { temp: 'thermo', humidity: 'drop', gas: 'flame', door: 'door', motion: 'motion', leak: 'drop', current: 'bolt', vibration: 'wifi' };
const WORDS: Record<string, [string, string]> = { temp: ['Too cold', 'Too hot'], humidity: ['Too dry', 'Too humid'], gas: ['Low', 'Gas / smoke detected'] };

/**
 * Plain-language state of one sensor: big value, what it means, where it sits against the limits (gauge),
 * and whether it is rising or falling compared with ~10 minutes ago. Colours follow the alert engine's severity.
 */
export function ReadingCard({ sensor, rule, previous, now, staleAfterS }: { sensor: Sensor; rule: AlertRule | null; previous: number | null; now: number; staleAfterS: number }) {
  const t = sensorType(sensor.metric);
  const v = sensor.last_value;
  const stale = !sensor.last_at || now - Date.parse(sensor.last_at) > staleAfterS * 1000;
  const sev = stale ? 'offline' : sensor.severity;
  const unit = t?.unit ? ` ${t.unit}` : '';

  if (t?.kind === 'boolean') {
    const on = v === 1;
    const meaning = sensor.metric === 'door' ? (on ? 'The door is open' : 'The door is closed')
      : sensor.metric === 'motion' ? (on ? 'Someone or something is moving' : 'No movement')
      : sensor.metric === 'leak' ? (on ? 'Water detected!' : 'Dry') : formatValue(sensor.metric, v);
    return (
      <div className={`reading ${sev}`}>
        <div className="reading-top"><span className="reading-ico"><Icon name={METRIC_ICON[sensor.metric] ?? 'monitor'} size={18} /></span><span className="reading-name">{sensor.label || metricLabel(sensor.metric)}</span></div>
        <div className="reading-value">{v === null ? '—' : formatValue(sensor.metric, v)}</div>
        <div className="reading-meaning">{stale ? 'No recent data' : meaning}{rule?.bool_severity && on && !stale ? ` · raises a ${rule.bool_severity}` : ''}</div>
        <div className="reading-foot faint">{sensor.last_at ? `updated ${timeAgo(sensor.last_at, now)}` : 'never reported'}</div>
      </div>
    );
  }

  const limits = rule?.enabled ? rule : null;
  const [lowWord, highWord] = WORDS[sensor.metric] ?? ['Too low', 'Too high'];
  let meaning = 'No limits set yet';
  if (v !== null && limits) {
    if (limits.crit_high !== null && v >= limits.crit_high) meaning = `${highWord}: above the critical limit (${limits.crit_high}${unit})`;
    else if (limits.warn_high !== null && v >= limits.warn_high) meaning = `${highWord}: above the warning limit (${limits.warn_high}${unit})`;
    else if (limits.crit_low !== null && v <= limits.crit_low) meaning = `${lowWord}: below the critical limit (${limits.crit_low}${unit})`;
    else if (limits.warn_low !== null && v <= limits.warn_low) meaning = `${lowWord}: below the warning limit (${limits.warn_low}${unit})`;
    else meaning = sev === 'normal' ? 'Normal, within your limits' : 'Back within limits (alert clears soon)';
  }
  if (stale) meaning = 'No recent data from the device';

  // Trend vs ~10 min ago, ignoring tiny changes (sensor noise)
  const tol = Math.max(0.2, Math.abs(v ?? 0) * 0.01);
  const trend = v === null || previous === null ? null : v - previous > tol ? 'up' : previous - v > tol ? 'down' : 'flat';

  // Gauge domain from the limits and the value
  const pts = [limits?.crit_low, limits?.warn_low, limits?.warn_high, limits?.crit_high, v].filter((x): x is number => x !== null && x !== undefined);
  const range = t?.range ?? [0, 100];
  let lo = pts.length ? Math.min(...pts) : range[0], hi = pts.length ? Math.max(...pts) : range[1];
  const pad = (hi - lo) * 0.3 || Math.max(1, Math.abs(hi) * 0.2);
  lo -= pad; hi += pad;
  const pct = (x: number) => Math.min(100, Math.max(0, ((x - lo) / (hi - lo)) * 100));
  const g = 'var(--ok)', a = 'var(--warn)', r = 'var(--crit)';
  const stops: string[] = [];
  const zone = (color: string, from: number, to: number) => stops.push(`${color} ${from}%`, `${color} ${to}%`);
  if (limits) {
    const cl = limits.crit_low !== null ? pct(limits.crit_low) : 0, wl = limits.warn_low !== null ? pct(limits.warn_low) : cl;
    const wh = limits.warn_high !== null ? pct(limits.warn_high) : 100, ch = limits.crit_high !== null ? pct(limits.crit_high) : 100;
    zone(r, 0, cl); zone(a, cl, wl); zone(g, wl, Math.min(wh, ch)); zone(a, Math.min(wh, ch), ch); zone(r, ch, 100);
  }

  return (
    <div className={`reading ${sev}`}>
      <div className="reading-top"><span className="reading-ico"><Icon name={METRIC_ICON[sensor.metric] ?? 'monitor'} size={18} /></span><span className="reading-name">{sensor.label || metricLabel(sensor.metric)}</span>
        {trend && <span className={`trend ${trend}`} title="Compared with about 10 minutes ago">{trend === 'up' ? '▲ rising' : trend === 'down' ? '▼ falling' : '■ steady'}</span>}</div>
      <div className="reading-value">{formatValue(sensor.metric, v)}</div>
      <div className="reading-meaning">{meaning}</div>
      {limits && v !== null && (
        <div className="gauge" title="Green = normal, amber = warning, red = critical">
          <div className="gauge-bar" style={{ background: `linear-gradient(90deg, ${stops.join(', ')})` }} />
          <span className="gauge-mark" style={{ left: `${pct(v)}%` }} />
        </div>
      )}
      <div className="reading-foot faint">{sensor.last_at ? `updated ${timeAgo(sensor.last_at, now)}` : 'never reported'}{!t?.calibrated ? ' · uncalibrated (relative value)' : ''}</div>
    </div>
  );
}
