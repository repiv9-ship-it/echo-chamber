import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ok, sb } from '../lib/supabase';
import { useAsync, useNow, useWorkspace } from '../lib/workspace';
import type { AlertRule, DeviceEvent } from '../lib/types';
import { RANGES, dateTime, deviceStatus, formatValue, metricLabel, timeAgo } from '../lib/format';
import { TopBar } from '../components/Shell';
import { Empty, ErrorBox, Loading, Panel, Status } from '../components/ui';
import { SensorChart } from '../components/SensorChart';
import { ReadingCard } from '../components/ReadingCard';
import { Icon } from '../components/icons';

const EVENT_WORDS: Record<string, string> = {
  mqtt_connected: 'Connected to the broker', online: 'Started sending data', disconnected: 'Lost connection', offline_timeout: 'Went silent (no data)',
  boot: 'Restarted', door_opened: 'Door opened', door_closed: 'Door closed', motion_detected: 'Movement detected', alert_level: 'Changed alert level',
  invalid_payload: 'Sent a message the platform could not accept', sensor_discovered: 'New sensor found', gas_sensor_ready: 'Gas sensor warmed up', topic_updated: 'Topic updated'
};
const eventWords = (t: string) => EVENT_WORDS[t] ?? t.replace(/_/g, ' ');

const CONNECTION_TYPES = ['mqtt_connected', 'online', 'disconnected', 'offline_timeout'];

/** Cross-device monitoring: filter by room / device / metric / range; charts show stored telemetry only. */
export default function Monitoring() {
  const ws = useWorkspace();
  const now = useNow(15_000);
  const [params, setParams] = useSearchParams();
  const room = params.get('room') ?? '';
  const device = params.get('device') ?? '';
  const metric = params.get('metric') ?? '';
  const rangeKey = params.get('range') ?? '6h';
  const range = RANGES.find(r => r.key === rangeKey) ?? RANGES[1];
  const set = (k: string, v: string) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); if (k === 'room') p.delete('device'); setParams(p, { replace: true }); };

  const devices = useMemo(() => ws.devices.filter(d => !room || d.room_id === room), [ws.devices, room]);
  const deviceIds = useMemo(() => new Set(devices.map(d => d.id)), [devices]);
  const metrics = useMemo(() => [...new Set(ws.sensors.map(s => s.metric))].sort(), [ws.sensors]);
  const sensors = useMemo(() => ws.sensors
    .filter(s => s.enabled && deviceIds.has(s.device_id) && (!device || s.device_id === device) && (!metric || s.metric === metric))
    .sort((a, b) => a.device_id.localeCompare(b.device_id) || a.metric.localeCompare(b.metric)), [ws.sensors, deviceIds, device, metric]);
  const shown = sensors.slice(0, 24);

  const rules = useAsync(async () => {
    if (!sensors.length) return new Map<string, AlertRule>();
    const rows = ok(await sb().from('alert_rules').select('*').in('sensor_id', sensors.map(s => s.id))) as AlertRule[];
    return new Map(rows.map(r => [r.sensor_id, r]));
  }, [sensors.map(s => s.id).join(',')]);

  const events = useAsync(async () => {
    let q = sb().from('device_events').select('*').eq('org_id', ws.org!.id).gte('occurred_at', new Date(Date.now() - range.ms).toISOString())
      .order('occurred_at', { ascending: false }).limit(200);
    if (device) q = q.eq('device_id', device);
    else if (room) q = q.in('device_id', devices.map(d => d.id).concat('00000000-0000-0000-0000-000000000000'));
    return ok(await q) as DeviceEvent[];
  }, [ws.org?.id, device, room, range.key, ws.recentEvents[0]?.id]);

  // Value of each shown sensor ~10 minutes ago, for the rising / falling arrows (one query).
  const previous = useAsync(async () => {
    if (!sensors.length) return new Map<string, number>();
    const rows = ok(await sb().from('telemetry').select('sensor_id, value').in('sensor_id', sensors.map(s => s.id))
      .gte('recorded_at', new Date(Date.now() - 15 * 60_000).toISOString()).lte('recorded_at', new Date(Date.now() - 8 * 60_000).toISOString())
      .order('recorded_at', { ascending: false }).limit(1000)) as { sensor_id: string; value: number }[];
    const m = new Map<string, number>();
    for (const r of rows) if (!m.has(r.sensor_id)) m.set(r.sensor_id, r.value);
    return m;
  }, [sensors.map(s => s.id).join(','), Math.floor(now / 60_000)]);
  const [chartsOpen, setChartsOpen] = useState<Record<string, boolean>>({});
  const groups = useMemo(() => {
    const ids = [...new Set(shown.map(s => s.device_id))];
    return ids.map(id => ({ device: ws.devices.find(d => d.id === id)!, sensors: shown.filter(s => s.device_id === id) })).filter(g => g.device);
  }, [shown, ws.devices]);

  const devName = (id: string | null) => ws.devices.find(d => d.id === id)?.name ?? 'Unknown device';
  const connEvents = (events.data ?? []).filter(e => CONNECTION_TYPES.includes(e.type));
  const otherEvents = (events.data ?? []).filter(e => !CONNECTION_TYPES.includes(e.type));

  return (
    <>
      <TopBar crumbs={['Live Monitoring']} />
      <div className="page" data-tour="monitoring">
        <div className="page-head">
          <div><h1>Live Monitoring</h1><p>What every sensor reads right now, what it means, and how it changed. Updates live.</p></div>
          <div className="btn-row" style={{ flexWrap: 'wrap' }}>
            <select className="input" style={{ width: 150 }} value={room} onChange={e => set('room', e.target.value)} aria-label="Room">
              <option value="">All rooms</option>{ws.rooms.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
            <select className="input" style={{ width: 160 }} value={device} onChange={e => set('device', e.target.value)} aria-label="Device">
              <option value="">All devices</option>{devices.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
            <select className="input" style={{ width: 140 }} value={metric} onChange={e => set('metric', e.target.value)} aria-label="Sensor type">
              <option value="">All sensors</option>{metrics.map(m => <option key={m} value={m}>{metricLabel(m)}</option>)}
            </select>
            <div className="seg" role="group" aria-label="Time range">
              {RANGES.map(r => <button key={r.key} className={r.key === range.key ? 'active' : ''} onClick={() => set('range', r.key)}>{r.label}</button>)}
            </div>
          </div>
        </div>

        {ws.devices.length === 0 ? (
          <section className="panel"><Empty title="Nothing to monitor yet" action={<Link className="btn primary" to="/devices?new=1">Register a device</Link>}>Charts appear once a registered device publishes telemetry.</Empty></section>
        ) : sensors.length === 0 ? (
          <section className="panel"><Empty title="No sensors match these filters">Sensors are created when a device is registered or when it first publishes a metric.</Empty></section>
        ) : (
          <div className="stack" style={{ gap: 16 }}>
            <div className="legend-help small"><span><span className="dot normal" />Normal</span><span><span className="dot warning" />Warning: above / below your warning limit</span><span><span className="dot critical" />Critical: needs action now</span><span><span className="dot offline" />No recent data</span></div>
            {groups.map(({ device: d, sensors: list }) => {
              const st = deviceStatus(d);
              const roomName = ws.rooms.find(r => r.id === d.room_id)?.name ?? 'No room';
              const bad = list.filter(s => s.severity === 'critical' || s.severity === 'warning');
              return (
                <section key={d.id} className={`panel monitor-device ${st}`}>
                  <header className="monitor-head">
                    <div style={{ minWidth: 0 }}>
                      <h2 className="row"><Link to={`/devices/${d.id}`}>{d.name}</Link><Status value={st} /></h2>
                      <div className="faint small">{roomName} · {d.connection === 'online' ? `sending data, last ${timeAgo(d.last_seen_at, now)}` : d.connection === 'offline' ? `offline since ${timeAgo(d.last_seen_at, now)}` : 'never connected'}</div>
                    </div>
                    <div className={`monitor-summary ${bad.some(s => s.severity === 'critical') ? 'critical' : bad.length ? 'warning' : st === 'offline' ? 'offline' : 'normal'}`}>
                      <Icon name={bad.length ? 'alert' : st === 'offline' ? 'wifi' : 'check'} size={16} />
                      {st === 'offline' ? 'No data: check power and Wi-Fi' : bad.length ? `${bad.length} reading${bad.length > 1 ? 's' : ''} out of range: ${bad.map(s => metricLabel(s.metric)).join(', ')}` : 'Everything is within limits'}
                    </div>
                  </header>
                  <div className="readings">
                    {list.map(s => <ReadingCard key={s.id} sensor={s} rule={rules.data?.get(s.id) ?? null} previous={previous.data?.get(s.id) ?? null} now={now} staleAfterS={d.offline_after_s} />)}
                  </div>
                  <button className="btn sm ghost" style={{ margin: '0 16px 12px' }} onClick={() => setChartsOpen(o => ({ ...o, [d.id]: !(o[d.id] ?? true) }))}>
                    <Icon name="chevron" size={12} className={(chartsOpen[d.id] ?? true) ? 'rot90' : ''} />{(chartsOpen[d.id] ?? true) ? 'Hide history charts' : `Show history charts (last ${range.label})`}
                  </button>
                  {(chartsOpen[d.id] ?? true) && (<>
                    <p className="faint small" style={{ margin: '0 16px 8px' }}>Solid line = readings. Dashed lines = your limits (amber = warning, red = critical). Gaps = no data.</p>
                    <div className="grid cols-2" style={{ padding: '0 12px 14px' }}>
                      {list.map(s => (
                        <div key={s.id} className="chart-card">
                          <div className="row between small" style={{ padding: '2px 4px 6px' }}><strong>{s.label || metricLabel(s.metric)}</strong><span className="faint">now {formatValue(s.metric, s.last_value)}</span></div>
                          <SensorChart sensor={s} rangeMs={range.ms} rule={rules.data?.get(s.id) ?? null} height={170} />
                        </div>
                      ))}
                    </div>
                  </>)}
                </section>
              );
            })}
          </div>
        )}
        {sensors.length > shown.length && <p className="muted" style={{ marginTop: 8 }}>Showing the first {shown.length} of {sensors.length} sensors. Narrow the filters to see the rest.</p>}

        <div className="grid cols-2" style={{ marginTop: 16 }}>
          <Panel title="Connection history" sub={`last ${range.label}`} flush>
            {events.loading && !events.data ? <Loading /> : events.error ? <ErrorBox error={events.error} retry={events.reload} />
              : connEvents.length === 0 ? <Empty title="No connection changes in this period" /> : (
                <ul className="list">{connEvents.slice(0, 60).map(e => (
                  <li key={e.id}><span className={`dot ${e.type === 'mqtt_connected' || e.type === 'online' ? 'online' : 'offline'}`} style={{ marginTop: 6 }} />
                    <div style={{ flex: 1, minWidth: 0 }}><div><strong>{devName(e.device_id)}</strong> {eventWords(e.type).toLowerCase()}</div><div className="muted">{dateTime(e.occurred_at)}</div></div></li>
                ))}</ul>
              )}
          </Panel>
          <Panel title="What happened" sub={`last ${range.label}`} flush>
            {events.loading && !events.data ? <Loading /> : otherEvents.length === 0 ? <Empty title="No device events in this period" /> : (
              <ul className="list">{otherEvents.slice(0, 60).map(e => (
                <li key={e.id}><span className={`dot ${e.severity === 'critical' ? 'critical' : e.severity === 'warning' ? 'warning' : 'normal'}`} style={{ marginTop: 6 }} />
                  <div style={{ flex: 1, minWidth: 0 }}><div><strong>{devName(e.device_id)}</strong> {eventWords(e.type).toLowerCase()}</div>{e.message && <div className="small">{e.message}</div>}<div className="muted">{dateTime(e.occurred_at)}</div></div></li>
              ))}</ul>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}
