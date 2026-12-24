import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { SENSOR_TYPES, validateRule } from '@echo/shared';
import { sb, ok, publicConfig } from '../lib/supabase';
import { api } from '../lib/api';
import { useAsync, useNow, useWorkspace } from '../lib/workspace';
import type { AlertRule, Analysis, Device, DeviceEvent, FirmwareVersion, MqttTopic, Sensor, Suggestion } from '../lib/types';
import { connectionLabel, dateTime, deviceStatus, formatValue, localTimes, metricLabel, RANGES, sensorType, timeAgo } from '../lib/format';
import { TopBar } from '../components/Shell';
import { Icon } from '../components/icons';
import { DeviceSketch } from '../components/DeviceSketch';
import { AiVisuals } from '../components/AiVisuals';
import { AccessHours } from '../components/AccessHours';
import { Confirm, CopyButton, Empty, ErrorBox, Loading, Markdown, Modal, Panel, Status, download, toast, toastError } from '../components/ui';
import { SensorChart } from '../components/SensorChart';
import { AnalysisView, FirmwareUpload } from '../components/Firmware';
import { Outputs } from '../components/Outputs';

const TABS = ['overview', 'thresholds', 'mqtt', 'firmware', 'events', 'ai'] as const;
type Tab = typeof TABS[number];

export default function DevicePage() {
  const { id } = useParams();
  const ws = useWorkspace();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams(), tab = TABS.find(t => t === params.get('tab')) ?? 'overview', setTab = (t: Tab) => setParams(t === 'overview' ? {} : { tab: t }, { replace: true });
  const [edit, setEdit] = useState(false);
  const [del, setDel] = useState(false);
  const device = ws.devices.find(d => d.id === id);
  if (!device) return <><TopBar crumbs={[<Link to="/devices">Devices</Link>, 'Device']} /><div className="page"><Empty title="Device not found">It may have been deleted or belongs to another workspace.</Empty></div></>;
  const room = ws.rooms.find(r => r.id === device.room_id);
  const sensors = ws.sensors.filter(s => s.device_id === device.id);

  return (
    <>
      <TopBar crumbs={[<Link to="/devices">Devices</Link>, device.name]}>
        {ws.canEdit && <button className="btn sm ghost" onClick={() => setEdit(true)}><Icon name="edit" size={14} /><span className="hide-mobile">Edit</span></button>}
      </TopBar>
      <div className="page">
        <div className="page-head">
          <div>
            <div className="row wrap"><h1>{device.name}</h1><Status value={deviceStatus(device)} label={device.connection === 'never_connected' ? 'Never connected' : undefined} /></div>
            <p className="row wrap small">
              <span>{room ? <Link to={`/rooms/${room.id}`}>{room.name}</Link> : 'No room'}</span>·<span>{connectionLabel(device.connection)}, last seen {timeAgo(device.last_seen_at)}</span>·<span className="topic">{device.topic_base}</span>
            </p>
          </div>
          <div className="btn-row">
          {ws.canEdit && <Link className="btn sm" to={`/devices/${device.id}/setup`}><Icon name="chip" size={14} />Setup assistant</Link>}
          {room && <Link className="btn sm" to={`/rooms/${room.id}?place=${device.id}`}><Icon name="cube" size={14} />{device.placed ? 'View in 3D' : 'Place in 3D'}</Link>}
          </div>
        </div>
        <div className="tabs" role="tablist">
          {([['overview', 'Overview'], ['thresholds', 'Thresholds'], ['mqtt', 'MQTT'], ['firmware', 'Firmware'], ['events', 'Events'], ['ai', 'AI analysis']] as [Tab, string][]).map(([k, l]) =>
            <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{l}</button>)}
        </div>
        {tab === 'overview' && <OverviewTab device={device} sensors={sensors} />}
        {tab === 'thresholds' && <div data-tour="thresholds"><ThresholdsTab device={device} sensors={sensors} /></div>}
        {tab === 'mqtt' && <MqttTab device={device} />}
        {tab === 'firmware' && <FirmwareTab device={device} />}
        {tab === 'events' && <EventsTab device={device} />}
        {tab === 'ai' && <AiTab device={device} />}
      </div>
      {edit && <EditDevice device={device} onClose={() => setEdit(false)} onDelete={() => { setEdit(false); setDel(true); }} />}
      {del && <Confirm title={`Delete ${device.name}?`} danger requireText={device.name} confirmLabel="Delete device"
        message="This permanently deletes the device, its sensors, all telemetry, events and incidents, and revokes its MQTT credentials. This cannot be undone."
        onConfirm={async () => { await api(`/api/devices/${device.id}`, { method: 'DELETE' }); await ws.reload(['devices', 'sensors', 'incidents']); nav('/devices'); }} onClose={() => setDel(false)} />}
    </>
  );
}

function OverviewTab({ device, sensors }: { device: Device; sensors: Sensor[] }) {
  const ws = useWorkspace();
  useNow(10_000);
  const [range, setRange] = useState<(typeof RANGES)[number]>(RANGES[2]);
  const rules = useAsync(async () => ok(await sb().from('alert_rules').select('*').in('sensor_id', sensors.map(s => s.id).length ? sensors.map(s => s.id) : ['00000000-0000-0000-0000-000000000000'])) as AlertRule[], [sensors.length]);
  const alerts = ws.incidents.filter(i => i.device_id === device.id);
  const enabled = sensors.filter(s => s.enabled);
  return (
    <div className="stack" style={{ gap: 16 }}>
      {device.connection === 'never_connected' && <div className="notice"><Icon name="wifi" /><span style={{ flex: 1 }}>This device has not connected yet. The setup assistant shows the wiring and puts the program on the board.</span>{ws.canEdit && <Link className="btn sm primary" to={`/devices/${device.id}/setup`}>Set it up</Link>}</div>}
      {device.connection === 'offline' && <div className="notice warn"><Icon name="wifi" />Offline: no data for more than {device.offline_after_s} s (last seen {dateTime(device.last_seen_at)}). Values below are the last known readings.</div>}
      {alerts.length > 0 && <Panel title="Active alerts" flush><ul className="list">{alerts.map(a => <li key={a.id}><Status value={a.severity} /><div style={{ flex: 1 }}><div>{a.title}</div><div className="faint small">{localTimes(a.detail ?? '')} · since {timeAgo(a.opened_at)}</div></div><Link className="btn sm" to={`/incidents?id=${a.id}`}>Open</Link></li>)}</ul></Panel>}
      <Outputs device={device} />
      <section className="panel">
        <div className="panel-head"><h2>Current readings</h2></div>
        {enabled.length === 0 ? <Empty title="No sensors">Add sensors in the Thresholds tab or upload firmware.</Empty> : (
          <div className="metric-grid">{enabled.map(s => (
            <div key={s.id} className="metric-tile">
              <div className="faint small row"><span className={`dot ${device.connection === 'online' ? s.severity : 'offline'}`} />{metricLabel(s.metric)}{!sensorType(s.metric)?.calibrated && <span className="badge warning" title="Uncalibrated raw value">raw</span>}</div>
              <div className="v">{formatValue(s.metric, s.last_value)}</div>
              <div className="faint small">{s.last_at ? timeAgo(s.last_at) : 'no reading yet'}</div>
            </div>
          ))}</div>
        )}
      </section>
      {enabled.length > 0 && (
        <section className="panel">
          <div className="panel-head"><h2>History</h2><div className="seg">{RANGES.map(r => <button key={r.key} className={r.key === range.key ? 'active' : ''} onClick={() => setRange(r)}>{r.label}</button>)}</div></div>
          <div className="panel-body grid cols-2">
            {enabled.map(s => (
              <div key={s.id}>
                <div className="row between small" style={{ marginBottom: 4 }}><strong style={{ fontWeight: 500 }}>{metricLabel(s.metric)}</strong><span className="faint">{sensorType(s.metric)?.unit}</span></div>
                <SensorChart sensor={s} rangeMs={range.ms} rule={rules.data?.find(r => r.sensor_id === s.id)} height={180} />
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function ThresholdsTab({ device, sensors }: { device: Device; sensors: Sensor[] }) {
  const ws = useWorkspace();
  const rules = useAsync(async () => ok(await sb().from('alert_rules').select('*').eq('org_id', device.org_id)) as AlertRule[], [device.id]);
  const suggestions = useAsync(async () => ok(await sb().from('threshold_suggestions').select('*').eq('status', 'pending').in('sensor_id', sensors.map(s => s.id).length ? sensors.map(s => s.id) : ['00000000-0000-0000-0000-000000000000'])) as Suggestion[], [sensors.length]);
  const [adding, setAdding] = useState(false);
  const [offline, setOffline] = useState(device.offline_after_s);
  if (rules.loading && !rules.data) return <Loading />;
  if (rules.error) return <ErrorBox error={rules.error} retry={rules.reload} />;
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="notice small"><Icon name="shield" /><div>Alerts are decided only by these deterministic thresholds. AI suggestions stay pending until you approve them. Leave a field empty to disable that limit.</div></div>
      {sensors.map(s => <RuleEditor key={s.id} sensor={s} rule={rules.data?.find(r => r.sensor_id === s.id) ?? null} suggestion={suggestions.data?.find(x => x.sensor_id === s.id) ?? null}
        onSaved={() => { rules.reload(); suggestions.reload(); }} />)}
      {ws.canEdit && <div className="btn-row"><button className="btn" onClick={() => setAdding(true)}><Icon name="plus" size={14} />Add sensor</button></div>}
      <Panel title="Offline detection">
        <div className="row wrap">
          <label className="field" style={{ width: 220 }}><span>Mark offline after (seconds without data)</span><input className="input" type="number" min={30} max={86400} value={offline} onChange={e => setOffline(Number(e.target.value))} disabled={!ws.canEdit} /></label>
          {ws.canEdit && <button className="btn" style={{ alignSelf: 'flex-end' }} onClick={async () => {
            try { ok(await sb().from('devices').update({ offline_after_s: offline }).eq('id', device.id).select('id').single()); ws.patchDevice({ id: device.id, offline_after_s: offline }); toast('Saved', 'success'); } catch (e) { toastError(e); }
          }}>Save</button>}
        </div>
        <p className="faint small" style={{ margin: '8px 0 0' }}>Set this to several times the device's publish interval. An offline incident opens as a warning and becomes critical after 5× this time.</p>
      </Panel>
      {adding && <AddSensors device={device} existing={sensors.map(s => s.metric)} onClose={() => setAdding(false)} />}
    </div>
  );
}

function RuleEditor({ sensor, rule, suggestion, onSaved }: { sensor: Sensor; rule: AlertRule | null; suggestion: Suggestion | null; onSaved: () => void }) {
  const ws = useWorkspace();
  const t = sensorType(sensor.metric);
  const isBool = t?.kind === 'boolean';
  const init = (k: keyof AlertRule) => (rule?.[k] === null || rule?.[k] === undefined ? '' : String(rule[k]));
  const [f, setF] = useState({ enabled: rule?.enabled ?? true, warn_high: init('warn_high'), crit_high: init('crit_high'), warn_low: init('warn_low'), crit_low: init('crit_low'),
    hysteresis: init('hysteresis') || '0', max_delta_per_min: init('max_delta_per_min'), cooldown_s: init('cooldown_s') || '300', bool_severity: rule?.bool_severity ?? '' });
  const [busy, setBusy] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  // Show the stored rule whenever it changes on the server (e.g. after an AI suggestion is approved).
  const ruleKey = rule ? JSON.stringify([rule.enabled, rule.warn_high, rule.crit_high, rule.warn_low, rule.crit_low, rule.hysteresis, rule.max_delta_per_min, rule.cooldown_s, rule.bool_severity]) : '';
  useEffect(() => {
    if (!rule) return;
    const v = (x: number | null | undefined) => (x === null || x === undefined ? '' : String(x));
    setF({ enabled: rule.enabled, warn_high: v(rule.warn_high), crit_high: v(rule.crit_high), warn_low: v(rule.warn_low), crit_low: v(rule.crit_low),
      hysteresis: v(rule.hysteresis) || '0', max_delta_per_min: v(rule.max_delta_per_min), cooldown_s: v(rule.cooldown_s) || '300', bool_severity: rule.bool_severity ?? '' });
  }, [ruleKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const [removing, setRemoving] = useState(false);
  const num = (v: string) => (v.trim() === '' ? null : Number(v));

  async function save() {
    const row = { org_id: sensor.org_id, sensor_id: sensor.id, enabled: f.enabled, warn_high: num(f.warn_high), crit_high: num(f.crit_high), warn_low: num(f.warn_low), crit_low: num(f.crit_low),
      hysteresis: num(f.hysteresis) ?? 0, max_delta_per_min: num(f.max_delta_per_min), cooldown_s: num(f.cooldown_s) ?? 300, bool_severity: (f.bool_severity || null) as AlertRule['bool_severity'] };
    if ([row.warn_high, row.crit_high, row.warn_low, row.crit_low, row.max_delta_per_min].some(v => v !== null && !Number.isFinite(v))) return toast('Thresholds must be numbers', 'error');
    const err = validateRule(row);
    if (err) return toast(err, 'error');
    setBusy(true);
    try {
      ok(await sb().from('alert_rules').upsert(row, { onConflict: 'sensor_id' }).select('id').single());
      await api(`/api/orgs/${sensor.org_id}/rules/refresh`, { method: 'POST' }).catch(() => {});
      toast(`${metricLabel(sensor.metric)} thresholds saved`, 'success');
      onSaved();
    } catch (e) { toastError(e); } finally { setBusy(false); }
  }

  const input = (k: keyof typeof f, label: string, hint?: string) => (
    <label className="field"><span>{label}{t?.unit && !hint ? ` (${t.unit})` : hint ? ` (${hint})` : ''}</span>
      <input className="input" inputMode="decimal" value={f[k] as string} onChange={e => setF(p => ({ ...p, [k]: e.target.value }))} disabled={!ws.canEdit} placeholder="off" /></label>
  );

  return (
    <section className="panel">
      <div className="panel-head">
        <h2 className="row"><span className={`dot ${sensor.severity}`} />{metricLabel(sensor.metric)}<span className="sub">{formatValue(sensor.metric, sensor.last_value)} · /{sensor.metric}</span></h2>
        <div className="btn-row">
          <label className="check small"><input type="checkbox" checked={f.enabled} disabled={!ws.canEdit} onChange={e => setF(p => ({ ...p, enabled: e.target.checked }))} />Alerts enabled</label>
          {ws.canEdit && <button className="btn sm ghost icon" title="Remove sensor" aria-label="Remove sensor" onClick={() => setRemoving(true)}><Icon name="trash" size={14} /></button>}
        </div>
      </div>
      <div className="panel-body stack">
        {!t?.calibrated && <div className="notice warn small"><Icon name="alert" size={14} />{t?.description}</div>}
        {isBool ? (
          <label className="field" style={{ maxWidth: 320 }}><span>When {t?.boolLabels?.[1].toLowerCase()} is detected</span>
            <select className="input" value={f.bool_severity} disabled={!ws.canEdit} onChange={e => setF(p => ({ ...p, bool_severity: e.target.value as never }))}>
              <option value="">Record only, no alert</option><option value="warning">Raise a warning</option><option value="critical">Raise a critical alert</option>
            </select></label>
        ) : (
          <div className="form-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))' }}>
            {input('warn_high', 'Warning above')}{input('crit_high', 'Critical above')}{input('warn_low', 'Warning below')}{input('crit_low', 'Critical below')}
            {input('hysteresis', 'Hysteresis')}{input('max_delta_per_min', 'Max change / min')}{input('cooldown_s', 'Auto-resolve after', 's')}
          </div>
        )}
        {sensor.metric === 'door' && <AccessHours targets={[{ sensor, rule }]} canEdit={ws.canEdit} onSaved={onSaved} />}
        {suggestion && <SuggestionBox s={suggestion} unit={t?.unit ?? ''} onDone={approved => {
          if (approved) { const v = (x: number | null | undefined) => (x === null || x === undefined ? '' : String(x)); const p = suggestion.proposed;
            setF(prev => ({ ...prev, enabled: true, warn_high: v(p.warn_high), crit_high: v(p.crit_high), warn_low: v(p.warn_low), crit_low: v(p.crit_low), hysteresis: String(p.hysteresis ?? 0) })); }
          onSaved();
        }} />}
        {ws.canEdit && <div className="btn-row">
          <button className="btn primary" disabled={busy} onClick={save}>{busy && <span className="spinner" />}Save thresholds</button>
          {!isBool && publicConfig?.ai.configured && !suggestion && <button className="btn" disabled={suggesting} onClick={async () => {
            setSuggesting(true);
            try { await api(`/api/sensors/${sensor.id}/suggest-thresholds`, { method: 'POST' }); onSaved(); } catch (e) { toastError(e); } finally { setSuggesting(false); }
          }}>{suggesting ? <span className="spinner" /> : <Icon name="spark" size={14} />}Suggest from history</button>}
        </div>}
      </div>
      {removing && <Confirm title={`Remove ${metricLabel(sensor.metric)}?`} danger confirmLabel="Remove sensor" message="The sensor, its thresholds and its telemetry history are deleted. If the device keeps publishing this metric it will be registered again."
        onConfirm={async () => { await api(`/api/devices/${sensor.device_id}/sensors/${sensor.id}`, { method: 'DELETE' }); await ws.reload(['sensors']); }} onClose={() => setRemoving(false)} />}
    </section>
  );
}

function SuggestionBox({ s, unit, onDone }: { s: Suggestion; unit: string; onDone: (approved: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const p = s.proposed;
  const decide = async (approve: boolean) => {
    setBusy(true);
    try { await api(`/api/suggestions/${s.id}/decide`, { body: { approve } }); toast(approve ? 'Suggested thresholds applied and active now' : 'Suggestion rejected', 'success'); onDone(approve); }
    catch (e) { toastError(e); } finally { setBusy(false); }
  };
  return (
    <div className="notice" style={{ flexDirection: 'column', gap: 8, borderColor: 'var(--accent)' }}>
      <div className="row"><Icon name="spark" size={14} /><strong>AI suggestion, not active until approved</strong></div>
      <div className="small mono">warn ≥ {p.warn_high ?? 'off'} · crit ≥ {p.crit_high ?? 'off'} · warn ≤ {p.warn_low ?? 'off'} · crit ≤ {p.crit_low ?? 'off'} · hysteresis {p.hysteresis} {unit}</div>
      {s.rationale && <div className="small">{s.rationale}</div>}
      <div className="btn-row"><button className="btn sm primary" disabled={busy} onClick={() => decide(true)}>Approve and apply</button><button className="btn sm" disabled={busy} onClick={() => decide(false)}>Reject</button></div>
    </div>
  );
}

function AddSensors({ device, existing, onClose }: { device: Device; existing: string[]; onClose: () => void }) {
  const ws = useWorkspace();
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const options = SENSOR_TYPES.filter(t => !existing.includes(t.metric));
  return (
    <Modal title="Add sensors" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" disabled={!sel.size || busy} onClick={async () => {
        setBusy(true);
        try { await api(`/api/devices/${device.id}/sensors`, { body: { metrics: [...sel] } }); await ws.reload(['sensors']); onClose(); } catch (e) { toastError(e); } finally { setBusy(false); }
      }}>Add</button></>}>
      {options.length === 0 ? <p className="muted">All supported sensor types are already on this device.</p> : <div className="stack" style={{ gap: 6 }}>{options.map(t => (
        <label key={t.metric} className="check"><input type="checkbox" checked={sel.has(t.metric)} onChange={() => setSel(s => { const n = new Set(s); if (n.has(t.metric)) n.delete(t.metric); else n.add(t.metric); return n; })} />{t.label} <code className="faint">/{t.metric}</code></label>
      ))}</div>}
      <p className="faint small">After adding sensors, download a fresh <code>echo_config.h</code> so the firmware enables them.</p>
    </Modal>
  );
}

function MqttTab({ device }: { device: Device }) {
  const ws = useWorkspace();
  const topics = useAsync(async () => ok(await sb().from('mqtt_topics').select('*').eq('device_id', device.id).order('created_at', { ascending: false })) as MqttTopic[], [device.topic_base]);
  const cfg = useAsync(() => api<{ configHeader: string; broker: { host: string; port: number; tls: boolean } }>(`/api/devices/${device.id}/config`), [device.topic_base]);
  const [rotate, setRotate] = useState(false);
  const [secret, setSecret] = useState<{ secret: string; configHeader: string } | null>(null);
  const sensors = ws.sensors.filter(s => s.device_id === device.id);
  const signed = publicConfig?.mqtt.signed ?? false;
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="grid cols-2">
        <Panel title="Connection">
          <dl className="kv">
            <dt>Broker</dt><dd>{cfg.data ? <><code>{cfg.data.broker.host}:{cfg.data.broker.port}</code> {cfg.data.broker.tls ? <span className="badge normal">TLS</span> : <span className="badge warning">plain TCP</span>}</> : '…'}</dd>
            <dt>{signed ? 'Client ID' : 'Username'}</dt><dd><code>{device.mqtt_username}</code></dd>
            <dt>{signed ? 'Signing key' : 'Secret'}</dt><dd>{signed ? 'Shown only at creation or rotation.' : 'Stored as a hash.'} {ws.canEdit && <button className="btn sm" onClick={() => setRotate(true)}><Icon name="key" size={14} />Rotate</button>}</dd>
            <dt>Status</dt><dd>{connectionLabel(device.connection)} · last connected {timeAgo(device.last_connected_at)}</dd>
            <dt>{signed ? 'Trust' : 'Permissions'}</dt><dd className="small">{signed
              ? <>Shared public broker: only messages signed with this device's key are accepted on <code>{device.topic_base}/…</code></>
              : <>Publish to <code>{device.topic_base}/&lt;channel&gt;</code> only · subscribe to <code>{device.topic_base}/config</code> only</>}</dd>
          </dl>
        </Panel>
        <Panel title="Topics" flush>
          <table className="table"><tbody>
            {sensors.map(s => <tr key={s.id}><td className="small">{metricLabel(s.metric)}</td><td><span className="topic">{device.topic_base}/{s.metric}</span></td></tr>)}
            <tr><td className="small">{signed ? 'Status (signed)' : 'Status (retained, LWT)'}</td><td><span className="topic">{device.topic_base}/status</span></td></tr>
            <tr><td className="small">All readings (JSON, your sketch)</td><td><span className="topic">{device.topic_base}/telemetry</span></td></tr>
            <tr><td className="small">Events</td><td><span className="topic">{device.topic_base}/events</span></td></tr>
            <tr><td className="small">Config (to device)</td><td><span className="topic">{device.topic_base}/config</span></td></tr>
          </tbody></table>
        </Panel>
      </div>
      <Panel title="Topic history" sub="renames and moves keep the device identity and its readings" flush>
        {topics.data?.length ? <table className="table"><thead><tr><th>Topic base</th><th>State</th><th className="hide-mobile">Since</th><th className="hide-mobile">Retired</th></tr></thead><tbody>
          {topics.data.map(t => <tr key={t.id}><td><span className="topic">{t.topic_base}</span></td><td>{t.active ? <span className="badge normal">active</span> : t.retired_at && Date.now() - Date.parse(t.retired_at) < 7 * 86400_000 ? <span className="badge warning">alias (grace)</span> : <span className="badge">retired</span>}</td>
            <td className="faint small hide-mobile">{dateTime(t.created_at)}</td><td className="faint small hide-mobile">{dateTime(t.retired_at)}</td></tr>)}
        </tbody></table> : <Loading />}
      </Panel>
      <DeviceSketch deviceId={device.id} topicBase={device.topic_base} />
      <Panel title="Signed firmware configuration (optional)" sub="echo_config.h for firmware/echo-node, without the key" actions={cfg.data && <><CopyButton text={cfg.data.configHeader} /><button className="btn sm" onClick={() => download('echo_config.h', cfg.data!.configHeader)}><Icon name="download" size={14} />Download</button></>}>
        {cfg.error ? <ErrorBox error={cfg.error} retry={cfg.reload} /> : cfg.data ? <pre className="code">{cfg.data.configHeader}</pre> : <Loading />}
      </Panel>
      {rotate && <Confirm title="Rotate device secret?" confirmLabel="Rotate secret" message="A new secret is generated. The device is disconnected and can only reconnect after it is flashed with the new echo_config.h."
        onConfirm={async () => setSecret(await api(`/api/devices/${device.id}/credentials`, { method: 'POST' }))} onClose={() => setRotate(false)} />}
      {secret && <Modal wide title="New device secret" onClose={() => setSecret(null)} footer={<button className="btn primary" onClick={() => setSecret(null)}>Done</button>}>
        <div className="stack">
          <div className="notice warn"><Icon name="key" />Shown only once. Download the config now.</div>
          <div className="row"><code style={{ wordBreak: 'break-all' }}>{secret.secret}</code><CopyButton text={secret.secret} /></div>
          <div className="btn-row"><button className="btn" onClick={() => download('echo_config.h', secret.configHeader)}><Icon name="download" size={14} />Download echo_config.h</button></div>
        </div>
      </Modal>}
    </div>
  );
}

function FirmwareTab({ device }: { device: Device }) {
  const ws = useWorkspace();
  const list = useAsync(async () => ok(await sb().from('firmware_versions').select('id, filename, size_bytes, sha256, analysis, created_at').eq('device_id', device.id).order('created_at', { ascending: false })) as FirmwareVersion[], [device.id]);
  const [open, setOpen] = useState<string | null>(null);
  const [source, setSource] = useState<string | null>(null);
  const current = list.data?.[0];
  const missing = current ? current.analysis.sensors.filter(s => s.confidence !== 'low' && !ws.sensors.some(x => x.device_id === device.id && x.metric === s.metric)).map(s => s.metric) : [];
  return (
    <div className="stack" style={{ gap: 16 }}>
      {ws.canEdit && <Panel title="Upload firmware or config"><FirmwareUpload orgId={device.org_id} deviceId={device.id} onAnalyzed={() => { list.reload(); toast('Firmware analyzed', 'success'); }} /></Panel>}
      {missing.length > 0 && ws.canEdit && <div className="notice"><Icon name="spark" /><div style={{ flex: 1 }}>The latest firmware publishes {missing.map(metricLabel).join(', ')}, which are not registered on this device.</div>
        <button className="btn sm" onClick={async () => { try { await api(`/api/devices/${device.id}/sensors`, { body: { metrics: missing } }); await ws.reload(['sensors']); } catch (e) { toastError(e); } }}>Add them</button></div>}
      <Panel title="Versions" flush>
        {list.loading && !list.data ? <Loading /> : !list.data?.length ? <Empty title="No firmware uploaded">Uploading is optional. It detects sensors and checks the MQTT setup.</Empty> : (
          <ul className="list">{list.data.map((f, i) => (
            <li key={f.id} style={{ flexDirection: 'column', alignItems: 'stretch' }}>
              <div className="row between wrap">
                <div><strong style={{ fontWeight: 500 }}>{f.filename}</strong> {i === 0 && <span className="badge normal">current</span>}<div className="faint small mono">{dateTime(f.created_at)} · {(f.size_bytes / 1024).toFixed(1)} KB · sha256 {f.sha256.slice(0, 12)}…</div></div>
                <div className="btn-row">
                  <button className="btn sm" onClick={() => setOpen(open === f.id ? null : f.id)}>{open === f.id ? 'Hide analysis' : 'Analysis'}</button>
                  <button className="btn sm ghost" onClick={async () => { try { setSource((ok(await sb().from('firmware_versions').select('content_redacted').eq('id', f.id).single()) as { content_redacted: string }).content_redacted); } catch (e) { toastError(e); } }}>Source</button>
                </div>
              </div>
              {open === f.id && <div style={{ marginTop: 12 }}><AnalysisView a={f.analysis} /></div>}
            </li>
          ))}</ul>
        )}
      </Panel>
      {source !== null && <Modal wide title="Stored source (secrets redacted)" onClose={() => setSource(null)}><pre className="code" style={{ maxHeight: '65vh' }}>{source}</pre></Modal>}
    </div>
  );
}

function EventsTab({ device }: { device: Device }) {
  const [type, setType] = useState('');
  const events = useAsync(async () => {
    let q = sb().from('device_events').select('*').eq('device_id', device.id).order('occurred_at', { ascending: false }).limit(200);
    if (type === 'connection') q = q.in('type', ['online', 'disconnected', 'mqtt_connected', 'offline_timeout']);
    else if (type === 'problems') q = q.in('severity', ['warning', 'critical']);
    return ok(await q) as DeviceEvent[];
  }, [device.id, type]);
  return (
    <Panel title="Event log" actions={<div className="seg">{[['', 'All'], ['connection', 'Connection'], ['problems', 'Warnings']].map(([k, l]) => <button key={k} className={type === k ? 'active' : ''} onClick={() => setType(k)}>{l}</button>)}</div>} flush>
      {events.error ? <div className="panel-body"><ErrorBox error={events.error} retry={events.reload} /></div> : events.loading && !events.data ? <Loading /> : !events.data?.length ? <Empty title="No events" /> : (
        <div className="table-wrap"><table className="table"><tbody>{events.data.map(e => (
          <tr key={e.id}><td className="faint small mono" style={{ whiteSpace: 'nowrap' }}>{dateTime(e.occurred_at)}</td>
            <td><span className={`badge ${e.severity === 'info' ? 'outline' : e.severity}`}>{e.type.replace(/_/g, ' ')}</span></td>
            <td className="small">{e.message}</td></tr>
        ))}</tbody></table></div>
      )}
    </Panel>
  );
}

function AiTab({ device }: { device: Device }) {
  const ws = useWorkspace();
  const past = useAsync(async () => ok(await sb().from('ai_analyses').select('*').eq('org_id', device.org_id).eq('scope', 'device').eq('subject_id', device.id).order('created_at', { ascending: false }).limit(10)) as Analysis[], [device.id]);
  const [busy, setBusy] = useState(false);
  if (!publicConfig?.ai.configured) return <div className="notice warn"><Icon name="spark" />AI analysis is unavailable: the server has no GROQ_API_KEY.</div>;
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="btn-row">
        <button className="btn primary" disabled={busy} onClick={async () => {
          setBusy(true);
          try {
            await api<Analysis>('/api/ai/chat', { body: { orgId: ws.org!.id, subject: { scope: 'device', id: device.id }, message: `Analyze device "${device.name}" over the last 24 hours: stability of each sensor, unusual values compared with its 7-day history, connection problems, and recommended checks.` } });
            past.reload();
          } catch (e) { toastError(e); } finally { setBusy(false); }
        }}>{busy ? <span className="spinner" /> : <Icon name="spark" size={14} />}Analyze last 24 h</button>
        <span className="faint small">Uses this device's stored telemetry, events and incidents.</span>
      </div>
      {past.data?.length ? past.data.map(a => (
        <Panel key={a.id} title={dateTime(a.created_at)} sub={a.model ?? undefined}><Markdown text={a.answer} /><AiVisuals visuals={a.context?.visuals} /></Panel>
      )) : !past.loading && <Empty title="No analyses yet" />}
    </div>
  );
}

function EditDevice({ device, onClose, onDelete }: { device: Device; onClose: () => void; onDelete: () => void }) {
  const ws = useWorkspace();
  const [name, setName] = useState(device.name);
  const [roomId, setRoomId] = useState(device.room_id ?? '');
  const [description, setDescription] = useState(device.description ?? '');
  const [busy, setBusy] = useState(false);
  const routing = name.trim() !== device.name || (roomId || null) !== device.room_id;
  return (
    <Modal title="Edit device" onClose={onClose} footer={<>
      <button className="btn danger" style={{ marginRight: 'auto' }} onClick={onDelete}><Icon name="trash" size={14} />Delete</button>
      <button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" disabled={busy || !name.trim()} onClick={async () => {
        setBusy(true);
        try {
          if (routing) await api(`/api/devices/${device.id}`, { method: 'PATCH', body: { name: name.trim(), roomId: roomId || null } });
          if (description !== (device.description ?? '')) ok(await sb().from('devices').update({ description: description || null }).eq('id', device.id).select('id').single());
          await ws.reload(['devices']);
          toast(routing ? 'Device updated. Its MQTT topic changed and the device was notified.' : 'Device updated', 'success');
          onClose();
        } catch (e) { toastError(e); } finally { setBusy(false); }
      }}>{busy && <span className="spinner" />}Save</button>
    </>}>
      <div className="stack">
        <label className="field"><span>Name</span><input className="input" maxLength={80} value={name} onChange={e => setName(e.target.value)} /></label>
        <label className="field"><span>Room</span><select className="input" value={roomId} onChange={e => setRoomId(e.target.value)}><option value="">No room</option>{ws.rooms.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
        <label className="field"><span>Description</span><textarea className="input" maxLength={500} value={description} onChange={e => setDescription(e.target.value)} /></label>
        {routing && <div className="notice warn small"><Icon name="wifi" />Renaming or moving changes the topic base. History and identity are kept. The device receives the new topic on its config topic, and the old topic stays accepted for 7 days.</div>}
      </div>
    </Modal>
  );
}
