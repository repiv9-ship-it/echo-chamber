import { useEffect, useMemo, useState } from 'react';
import { sb, ok } from '../lib/supabase';
import { useWorkspace } from '../lib/workspace';
import type { AlertRule, Sensor } from '../lib/types';
import { sensorType } from '../lib/format';
import { TimeChart, type Series, type Threshold } from './Chart';
import { ErrorBox } from './ui';
import { token, useThemeVersion } from '../lib/theme';

const RAW_LIMIT_MS = 6 * 3600_000;

interface Data { x: number[]; avg: (number | null)[]; min?: (number | null)[]; max?: (number | null)[]; raw: boolean }

/** Chart of one sensor from real database readings. Short ranges use raw rows; long ranges are bucketed in Postgres. */
export function SensorChart({ sensor, rangeMs, rule, height = 220, live = true }: { sensor: Sensor; rangeMs: number; rule?: AlertRule | null; height?: number; live?: boolean }) {
  const ws = useWorkspace();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [n, setN] = useState(0);
  const t = sensorType(sensor.metric);
  const isBool = t?.kind === 'boolean', look = useThemeVersion();

  useEffect(() => {
    let alive = true;
    setError(null);
    const to = new Date(), from = new Date(Date.now() - rangeMs);
    (async () => {
      if (rangeMs <= RAW_LIMIT_MS || isBool) {
        const rows = ok(await sb().from('telemetry').select('value, recorded_at').eq('sensor_id', sensor.id)
          .gte('recorded_at', from.toISOString()).order('recorded_at', { ascending: true }).limit(5000)) as { value: number; recorded_at: string }[];
        return { x: rows.map(r => Date.parse(r.recorded_at) / 1000), avg: rows.map(r => r.value), raw: true };
      }
      const pts = ok(await sb().rpc('telemetry_series', { p_sensor: sensor.id, p_from: from.toISOString(), p_to: to.toISOString(), p_buckets: 300 })) as { bucket: string; avg_value: number; min_value: number; max_value: number }[];
      return { x: pts.map(p => Date.parse(p.bucket) / 1000), avg: pts.map(p => p.avg_value), min: pts.map(p => p.min_value), max: pts.map(p => p.max_value), raw: false };
    })().then(d => alive && setData(withGaps(d, sensor))).catch(e => alive && setError(e.message));
    return () => { alive = false; };
  }, [sensor.id, rangeMs, n, isBool]); // eslint-disable-line react-hooks/exhaustive-deps

  // live append for raw views
  useEffect(() => {
    if (!live) return;
    return ws.onTelemetry(row => {
      if (row.sensor_id !== sensor.id) return;
      setData(d => {
        if (!d || !d.raw) return d;
        const cutoff = Date.now() / 1000 - rangeMs / 1000;
        const keep = d.x.findIndex(x => x >= cutoff);
        const start = keep < 0 ? d.x.length : keep;
        return { ...d, x: [...d.x.slice(start), Date.parse(row.recorded_at) / 1000], avg: [...d.avg.slice(start), row.value] };
      });
    });
  }, [sensor.id, rangeMs, live, ws]);

  const thresholds: Threshold[] = useMemo(() => {
    if (!rule?.enabled || isBool) return [];
    const out: Threshold[] = [], crit = token('--crit'), warn = token('--warn');
    if (rule.crit_high !== null) out.push({ value: rule.crit_high, color: crit, label: 'crit' });
    if (rule.warn_high !== null) out.push({ value: rule.warn_high, color: warn, label: 'warn' });
    if (rule.warn_low !== null) out.push({ value: rule.warn_low, color: warn, label: 'warn' });
    if (rule.crit_low !== null) out.push({ value: rule.crit_low, color: crit, label: 'crit' });
    return out;
  }, [rule, isBool, look]);

  const series: Series[] = useMemo(() => {
    if (!data) return [];
    const color = token(sensor.severity === 'critical' ? '--crit' : sensor.severity === 'warning' ? '--warn' : '--accent');
    const s: Series[] = [{ label: data.raw ? t?.label ?? sensor.metric : 'Average', color, values: data.avg }];
    if (data.min && data.max) s.push({ label: 'Min', color: token('--text-3'), values: data.min }, { label: 'Max', color: token('--text-3'), values: data.max });
    return s;
  }, [data, sensor.severity, sensor.metric, t?.label, look]);

  if (error) return <ErrorBox error={error} retry={() => setN(x => x + 1)} />;
  if (!data) return <div className="skeleton" style={{ height }} />;
  if (!data.x.length) return <div className="empty" style={{ height, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}><h3>No readings in this period</h3><p className="small">The device has not published this metric in the selected range.</p></div>;
  return <TimeChart x={data.x} series={series} height={height} thresholds={thresholds} unit={t?.unit ?? ''} step={isBool} yRange={isBool ? [-0.1, 1.1] : undefined} />;
}

/** Insert nulls where consecutive points are far apart so outages appear as gaps, not straight lines. */
function withGaps(d: Data, _s: Sensor): Data {
  if (d.x.length < 3) return d;
  const deltas = d.x.slice(1).map((x, i) => x - d.x[i]).sort((a, b) => a - b);
  const median = deltas[Math.floor(deltas.length / 2)] || 1;
  const gap = Math.max(median * 5, 60);
  const out: Data = { x: [], avg: [], min: d.min ? [] : undefined, max: d.max ? [] : undefined, raw: d.raw };
  for (let i = 0; i < d.x.length; i++) {
    if (i > 0 && d.x[i] - d.x[i - 1] > gap) { out.x.push(d.x[i - 1] + 1); out.avg.push(null); out.min?.push(null); out.max?.push(null); }
    out.x.push(d.x[i]); out.avg.push(d.avg[i]); out.min?.push(d.min![i]); out.max?.push(d.max![i]);
  }
  return out;
}
