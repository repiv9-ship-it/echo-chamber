import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { ok, sb, publicConfig } from '../lib/supabase';
import { useAsync, useNow, useWorkspace } from '../lib/workspace';
import type { Incident } from '../lib/types';
import { dateTime, localTimes, duration, formatValue, metricLabel, timeAgo } from '../lib/format';
import { TopBar } from '../components/Shell';
import { Icon } from '../components/icons';
import { Empty, ErrorBox, Loading, Markdown, Modal, Status, toast, toastError } from '../components/ui';
import { AiVisuals } from '../components/AiVisuals';
import { useIsMobile } from '../lib/use-mobile';
import { responsibleAt } from '@echo/shared';
import { fmtTime, useBadgeLog } from '../lib/access-log';

const PAGE = 100;

export default function Incidents() {
  const ws = useWorkspace();
  const now = useNow(10_000);
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'history' ? 'history' : 'active';
  const openId = params.get('id');
  const [severity, setSeverity] = useState('');
  const mobile = useIsMobile();
  const [q, setQ] = useState('');

  const history = useAsync(async () => {
    if (tab !== 'history') return [] as Incident[];
    return ok(await sb().from('incidents').select('*').eq('org_id', ws.org!.id).eq('status', 'resolved')
      .order('resolved_at', { ascending: false }).limit(PAGE)) as Incident[];
  }, [tab, ws.org?.id]);

  const rows = useMemo(() => (tab === 'active' ? ws.incidents : history.data ?? [])
    .filter(i => !severity || i.severity === severity || i.peak_severity === severity)
    .filter(i => { if (!q.trim()) return true; const t = q.trim().toLowerCase(); return [i.title, ws.devices.find(d => d.id === i.device_id)?.name, ws.rooms.find(r => r.id === i.room_id)?.name].some(v => v?.toLowerCase().includes(t)); }),
    [tab, ws.incidents, ws.devices, ws.rooms, history.data, severity, q]);

  const setParam = (k: string, v: string | null) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); setParams(p, { replace: k === 'tab' }); };
  const devName = (id: string | null) => ws.devices.find(d => d.id === id)?.name ?? '—';
  const roomName = (id: string | null) => ws.rooms.find(r => r.id === id)?.name ?? '—';

  return (
    <>
      <TopBar crumbs={['Incidents']} />
      <div className="page" data-tour="incidents">
        <div className="page-head">
          <div><h1>Incidents</h1><p>{ws.incidents.length} active · {ws.incidents.filter(i => i.status === 'open').length} unacknowledged</p></div>
          <div className="btn-row hide-mobile">
            <input className="input" style={{ width: 220 }} type="search" placeholder="Search title, device or room" value={q} onChange={e => setQ(e.target.value)} aria-label="Search incidents" />
            <select className="input" style={{ width: 140 }} value={severity} onChange={e => setSeverity(e.target.value)} aria-label="Severity">
              <option value="">Any severity</option><option value="critical">Critical</option><option value="warning">Warning</option>
            </select>
          </div>
        </div>
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'active'} className={tab === 'active' ? 'active' : ''} onClick={() => setParam('tab', null)}>Active ({ws.incidents.length})</button>
          <button role="tab" aria-selected={tab === 'history'} className={tab === 'history' ? 'active' : ''} onClick={() => setParam('tab', 'history')}>Resolved</button>
        </div>
        <section className="panel">
          {tab === 'history' && history.loading ? <Loading /> : tab === 'history' && history.error ? <ErrorBox error={history.error} retry={history.reload} />
            : rows.length === 0 ? <Empty title={tab === 'active' ? 'No active incidents' : 'No resolved incidents'}>
              {tab === 'active' ? 'Incidents open automatically when a sensor crosses a threshold, a device goes offline, or a binary sensor trips.' : 'Resolved incidents are kept for review and reports.'}
            </Empty> : (
              mobile ? (
                <ul className="m-list flush">{rows.map(i => (
                  <li key={i.id}><button onClick={() => setParam('id', i.id)}>
                    <span className={`m-ico ${i.severity}`}><Icon name={i.kind === 'offline' ? 'wifi' : 'alert'} size={18} /></span>
                    <span className="m-row-text"><strong>{i.title}</strong>
                      <span>{roomName(i.room_id)} · {tab === 'active' ? `${duration(i.opened_at, new Date(now).toISOString())}${i.status === 'acknowledged' ? ' · acknowledged' : ''}` : `resolved ${timeAgo(i.resolved_at, now)}`}</span></span>
                    <Icon name="chevron" size={16} className="m-chevron" />
                  </button></li>
                ))}</ul>
              ) :
              <div className="table-wrap"><table className="table">
                <thead><tr><th>Incident</th><th>Severity</th><th className="hide-mobile">Device</th><th className="hide-mobile">Room</th><th>{tab === 'active' ? 'Open for' : 'Resolved'}</th><th className="hide-mobile">Status</th></tr></thead>
                <tbody>{rows.map(i => (
                  <tr key={i.id} className="clickable" onClick={() => setParam('id', i.id)}>
                    <td><div style={{ fontWeight: 500 }}>{i.title}</div>{i.occurrences > 1 && <div className="muted">{i.occurrences} occurrences</div>}</td>
                    <td><Status value={i.severity} />{i.peak_severity !== i.severity && <div className="muted">peak {i.peak_severity}</div>}</td>
                    <td className="hide-mobile">{devName(i.device_id)}</td>
                    <td className="hide-mobile">{roomName(i.room_id)}</td>
                    <td>{tab === 'active' ? duration(i.opened_at, new Date(now).toISOString()) : timeAgo(i.resolved_at, now)}</td>
                    <td className="hide-mobile">{i.status === 'open' ? 'Unacknowledged' : i.status === 'acknowledged' ? 'Acknowledged' : 'Resolved'}{i.condition_cleared_at && i.status !== 'resolved' && <div className="muted">condition cleared</div>}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            )}
        </section>
        {tab === 'history' && (history.data?.length ?? 0) >= PAGE && <p className="muted" style={{ marginTop: 8 }}>Showing the latest {PAGE} resolved incidents.</p>}
      </div>
      {openId && <IncidentDrawer id={openId} onClose={() => setParam('id', null)} onChanged={() => { history.reload(); }} />}
    </>
  );
}

function IncidentDrawer({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const ws = useWorkspace();
  const inc = useAsync(async () => ok(await sb().from('incidents').select('*').eq('id', id).maybeSingle()) as Incident | null, [id, ws.incidents.find(i => i.id === id)?.last_seen_at, ws.incidents.find(i => i.id === id)?.status]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [explaining, setExplaining] = useState(false);
  const [explanation, setExplanation] = useState<string | null>(null);

  const i = inc.data;
  const sensor = i?.sensor_id ? ws.sensors.find(s => s.id === i.sensor_id) : null;
  const device = i?.device_id ? ws.devices.find(d => d.id === i.device_id) : null;

  const transition = async (status: 'acknowledged' | 'resolved') => {
    if (!i) return;
    setBusy(status);
    try {
      const patch: Partial<Incident> = { status };
      if (status === 'resolved' && note.trim()) patch.resolution_note = note.trim().slice(0, 2000);
      const row = ok(await sb().from('incidents').update(patch).eq('id', i.id).select('*').maybeSingle()) as Incident | null;
      if (!row) throw new Error('The incident could not be updated. You may not have permission.');
      inc.setData(row);
      await ws.reload(['incidents', 'devices']);
      onChanged();
      toast(status === 'resolved' ? 'Incident resolved' : 'Incident acknowledged', 'success');
    } catch (e) { toastError(e); } finally { setBusy(null); }
  };

  const explain = async () => {
    if (!i) return;
    setExplaining(true);
    try {
      const res = await api<{ answer: string }>(`/api/incidents/${i.id}/explain`, { body: {} });
      setExplanation(res.answer);
    } catch (e) { toastError(e); } finally { setExplaining(false); }
  };

  const fmt = (v: number | null) => (v == null ? '—' : sensor ? formatValue(sensor.metric, v) : String(v));

  return (
    <Modal drawer title={i ? i.title : 'Incident'} onClose={onClose} footer={i && ws.canEdit && i.status !== 'resolved' ? (
      <>
        {i.status === 'open' && <button className="btn" disabled={!!busy} onClick={() => transition('acknowledged')}>{busy === 'acknowledged' ? 'Saving…' : 'Acknowledge'}</button>}
        <button className="btn primary" disabled={!!busy} onClick={() => transition('resolved')}>{busy === 'resolved' ? 'Saving…' : 'Resolve'}</button>
      </>
    ) : undefined}>
      {inc.loading && !i ? <Loading /> : inc.error ? <ErrorBox error={inc.error} retry={inc.reload} /> : !i ? <Empty title="Incident not found">It may belong to another workspace or have been deleted.</Empty> : (
        <div className="stack">
          <div className="btn-row"><Status value={i.severity} /><span className="muted">peak {i.peak_severity} · {i.status}</span></div>
          {i.detail && <p style={{ margin: 0 }}>{localTimes(i.detail)}</p>}
          {i.room_id && <WhoWasNear roomId={i.room_id} at={i.opened_at} until={i.resolved_at} />}
          {i.condition_cleared_at && i.status !== 'resolved' && <div className="notice"><Icon name="check" />The condition cleared at {dateTime(i.condition_cleared_at)}. It will close automatically after the cooldown unless it recurs.</div>}
          <dl className="kv">
            <dt>Type</dt><dd>{i.kind.replace(/_/g, ' ')}</dd>
            <dt>Device</dt><dd>{device ? <Link to={`/devices/${device.id}`}>{device.name}</Link> : '—'}</dd>
            <dt>Sensor</dt><dd>{sensor ? (sensor.label || metricLabel(sensor.metric)) : '—'}</dd>
            <dt>Room</dt><dd>{i.room_id ? <Link to={`/rooms/${i.room_id}`}>{ws.rooms.find(r => r.id === i.room_id)?.name ?? 'Room'}</Link> : '—'}</dd>
            <dt>Opened</dt><dd>{dateTime(i.opened_at)}</dd>
            <dt>Last seen</dt><dd>{dateTime(i.last_seen_at)}</dd>
            <dt>Duration</dt><dd>{duration(i.opened_at, i.resolved_at)}</dd>
            <dt>Occurrences</dt><dd>{i.occurrences}</dd>
            {sensor && <><dt>First / last / peak</dt><dd>{fmt(i.first_value)} / {fmt(i.last_value)} / {fmt(i.peak_value)}</dd></>}
            <dt>Acknowledged</dt><dd>{i.acknowledged_at ? dateTime(i.acknowledged_at) : '—'}</dd>
            <dt>Resolved</dt><dd>{i.resolved_at ? dateTime(i.resolved_at) : '—'}</dd>
            {i.resolution_note && <><dt>Resolution note</dt><dd>{i.resolution_note}</dd></>}
          </dl>
          {sensor && sensor.metric === 'gas' && <div className="notice"><Icon name="alert" />Gas values are raw ADC percentages from an uncalibrated sensor, not gas concentrations.</div>}

          {ws.canEdit && i.status !== 'resolved' && (
            <label className="field"><span>Resolution note (optional)</span>
              <textarea className="input" rows={3} maxLength={2000} value={note} onChange={e => setNote(e.target.value)} placeholder="What was done, root cause, follow-up…" />
            </label>
          )}

          <div className="divider" />
          <div className="row between"><h3 style={{ margin: 0, fontSize: 14 }}>AI explanation</h3>
            {publicConfig?.ai.configured
              ? <button className="btn sm" disabled={explaining} onClick={explain}><Icon name="spark" size={14} />{explaining ? 'Analysing…' : explanation || i.ai_summary ? 'Re-analyse' : 'Explain'}</button>
              : <span className="muted">AI is not configured on the server</span>}
          </div>
          {(explanation ?? i.ai_summary) ? <><div className="md"><Markdown text={(explanation ?? i.ai_summary)!} /></div>
            <AiVisuals visuals={[
              ...(i.sensor_id && i.device_id ? [{ type: 'chart' as const, sensorId: i.sensor_id, deviceId: i.device_id, metric: ws.sensors.find(s => s.id === i.sensor_id)?.metric ?? '', hours: Math.min(168, Math.max(2, Math.ceil((Date.now() - Date.parse(i.opened_at)) / 3600_000) + 1)) }] : []),
              ...(i.room_id ? [{ type: 'room' as const, roomId: i.room_id, deviceIds: i.device_id ? [i.device_id] : [] }] : [])
            ]} /></>
            : <p className="muted" style={{ margin: 0 }}>The explanation uses this incident's stored telemetry and events. It separates measured facts from hypotheses and never changes thresholds on its own.</p>}
        </div>
      )}
    </Modal>
  );
}

/** Who was near by badge when it started: someone inside, or the last who entered. A lead, not an accusation. */
function WhoWasNear({ roomId, at, until }: { roomId: string; at: string; until: string | null }) {
  const log = useBadgeLog({ roomId, sinceMs: Math.max(7 * 24 * 3600_000, Date.now() - Date.parse(at) + 24 * 3600_000), limit: 1000 });
  if (!log.data) return null;
  const r = responsibleAt(log.data, roomId, at);
  // Nobody before it started: the people who badged in while it was going on are the next best lead.
  const during = log.data.filter(e => e.direction === 'in' && Date.parse(e.at) > Date.parse(at) && (!until || Date.parse(e.at) <= Date.parse(until))).reverse();
  if (!r.person && during.length) return (
    <div className="responsible">
      <span className="avatar">{(during[0].person ?? '?').slice(0, 1).toUpperCase()}</span>
      <div style={{ minWidth: 0 }}>
        <div className="faint small">Nobody was inside when it started · first in while it was ongoing</div>
        <strong>{during[0].person ?? during[0].uid}</strong> <span className="muted small">entered {fmtTime(during[0].at)}</span>
        {during.length > 1 && <div className="small muted">Then: {[...new Set(during.slice(1).map(o => o.person))].join(', ')}</div>}
      </div>
      <Link to="/access" className="btn ghost sm" style={{ marginLeft: 'auto' }}>Log</Link>
    </div>
  );
  if (!r.person) return <div className="notice small"><Icon name="badge" size={15} />No badge entry for this room around this incident.</div>;
  const others = r.inside.filter(p => p.uid !== r.person!.uid);
  return (
    <div className="responsible">
      <span className="avatar">{(r.person.person ?? '?').slice(0, 1).toUpperCase()}</span>
      <div style={{ minWidth: 0 }}>
        <div className="faint small">{r.stillInside ? 'Inside when it started' : 'Last person in before it started'}</div>
        <strong>{r.person.person ?? r.person.uid}</strong> <span className="muted small">entered {fmtTime(r.person.at)}</span>
        {others.length > 0 && <div className="small muted">Also inside: {others.map(o => o.person).join(', ')}</div>}
        <div className="small faint">Being near does not show that someone caused it.</div>
      </div>
      <Link to="/access" className="btn ghost sm" style={{ marginLeft: 'auto' }}>Log</Link>
    </div>
  );
}
