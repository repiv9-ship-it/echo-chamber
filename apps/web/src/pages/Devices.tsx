import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { SENSOR_TYPES, slugify } from '@echo/shared';
import { api } from '../lib/api';
import { useNow, useWorkspace } from '../lib/workspace';
import type { Device, FirmwareVersion } from '../lib/types';
import { deviceStatus, formatValue, metricLabel, timeAgo } from '../lib/format';
import { TopBar } from '../components/Shell';
import { Icon } from '../components/icons';
import { DeviceSketch } from '../components/DeviceSketch';
import { CopyButton, Empty, Modal, Status, download, toastError } from '../components/ui';
import { AnalysisView, FirmwareUpload } from '../components/Firmware';
import { useIsMobile } from '../lib/use-mobile';

export default function Devices() {
  const ws = useWorkspace();
  const nav = useNavigate();
  const now = useNow(15_000);
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const [room, setRoom] = useState(params.get('room') ?? '');
  const [status, setStatus] = useState('');
  const mobile = useIsMobile();
  const setupLink = `/devices/setup${room && room !== 'none' ? `?room=${room}` : ''}`;
  const [kind, setKind] = useState('');
  const [registering, setRegistering] = useState(params.get('new') === '1');

  const rows = useMemo(() => ws.devices.filter(d =>
    (!q || d.name.toLowerCase().includes(q.toLowerCase()) || d.topic_base.includes(q.toLowerCase()) || d.id.startsWith(q)) &&
    (!room || (room === 'none' ? !d.room_id : d.room_id === room)) &&
    (!status || deviceStatus(d) === status) &&
    (!kind || ws.sensors.some(x => x.device_id === d.id && x.metric === kind))
  ), [ws.devices, ws.sensors, q, room, status, kind]);
  const kinds = useMemo(() => [...new Set(ws.sensors.map(x => x.metric))].sort(), [ws.sensors]);

  return (
    <>
      <TopBar crumbs={['Devices']}>{ws.canEdit && <Link className="btn sm primary" to={setupLink} data-tour="add-device"><Icon name="plus" size={14} />{mobile ? 'Add' : 'Add device'}</Link>}</TopBar>
      {mobile ? (
        <div className="m-screen">
          <input className="m-search" type="search" placeholder="Search devices" value={q} onChange={e => setQ(e.target.value)} aria-label="Search devices" />
          <div className="m-chips">
            {[['', 'All'], ['critical', 'Critical'], ['warning', 'Warning'], ['offline', 'Offline'], ['normal', 'Normal']].map(([v, l]) => (
              <button key={l} className={status === v ? 'on' : ''} onClick={() => setStatus(v)}>{l}</button>
            ))}
          </div>
          {ws.devices.length === 0 ? <Empty title="No devices yet" action={ws.canEdit && <Link className="btn primary" to={setupLink}><Icon name="plus" size={14} />Add your first device</Link>}>A device is a small board with sensors. The assistant shows you how to wire it; uploading its program needs a computer.</Empty>
            : rows.length === 0 ? <Empty title="No device matches" />
            : [...ws.rooms.map(r => ({ id: r.id, name: r.name })), { id: null as string | null, name: 'Unassigned' }].map(g => {
              const list = rows.filter(d => d.room_id === g.id || (g.id === null && !ws.rooms.some(r => r.id === d.room_id)));
              if (!list.length) return null;
              return (
                <section key={g.id ?? 'none'} className="m-section">
                  <div className="m-section-head"><h2>{g.name}</h2></div>
                  <ul className="m-list">{list.map(d => {
                    const st = deviceStatus(d);
                    const vals = ws.sensors.filter(x => x.device_id === d.id && x.enabled && x.last_value != null && (x.metric === 'temp' || x.metric === 'humidity' || x.metric === 'door'));
                    return (
                      <li key={d.id}><button onClick={() => nav(`/devices/${d.id}`)}>
                        <span className={`m-ico ${st}`}><Icon name="device" size={18} /></span>
                        <span className="m-row-text"><strong>{d.name}</strong>
                          <span>{d.connection === 'online' ? (vals.map(x => formatValue(x.metric, x.last_value)).join(' · ') || 'Online') : d.connection === 'never_connected' ? 'Never connected' : `Offline · seen ${timeAgo(d.last_seen_at, now)}`}</span></span>
                        <span className={`m-badge ${st}`}>{st === 'normal' ? 'OK' : st[0].toUpperCase() + st.slice(1)}</span>
                        <Icon name="chevron" size={16} className="m-chevron" />
                      </button></li>
                    );
                  })}</ul>
                </section>
              );
            })}
        </div>
      ) : (
      <div className="page">
        <div className="page-head">
          <div><h1>Devices</h1><p>{ws.devices.length} registered · {ws.devices.filter(d => d.connection === 'online').length} online</p></div>
          <div className="btn-row">
            <input className="input" style={{ width: 200 }} placeholder="Search name, topic or ID" value={q} onChange={e => setQ(e.target.value)} aria-label="Search devices" />
            <select className="input" style={{ width: 160 }} value={room} onChange={e => setRoom(e.target.value)} aria-label="Room">
              <option value="">All rooms</option>{ws.rooms.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}<option value="none">Unassigned</option>
            </select>
            <select className="input" style={{ width: 130 }} value={status} onChange={e => setStatus(e.target.value)} aria-label="Status">
              <option value="">Any status</option><option value="normal">Normal</option><option value="warning">Warning</option><option value="critical">Critical</option><option value="offline">Offline</option>
            </select>
            <select className="input" style={{ width: 150 }} value={kind} onChange={e => setKind(e.target.value)} aria-label="Sensor type">
              <option value="">Any sensor</option>{kinds.map(k => <option key={k} value={k}>{metricLabel(k)}</option>)}
            </select>
          </div>
        </div>
        <section className="panel">
          {ws.devices.length === 0 ? <Empty title="No devices yet" action={ws.canEdit && <div className="btn-row"><Link className="btn primary" to={setupLink}><Icon name="plus" size={14} />Add your first device</Link><button className="btn" onClick={() => setRegistering(true)}>I have my own code</button></div>}>
            A device is a small board with sensors, for example an ESP32 that measures temperature. The assistant helps you choose it, wire it and upload its program.
          </Empty> : rows.length === 0 ? <Empty title="No device matches these filters" /> : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>Device</th><th>Status</th><th className="hide-mobile">Room</th><th className="hide-mobile">Latest readings</th><th className="hide-mobile">Last seen</th></tr></thead>
              <tbody>{rows.map(d => <DeviceRow key={d.id} d={d} now={now} onClick={() => nav(`/devices/${d.id}`)} />)}</tbody>
            </table></div>
          )}
        </section>
      </div>
      )}
      {registering && <RegisterDevice defaultRoom={room && room !== 'none' ? room : ''} onClose={() => { setRegistering(false); if (params.get('new')) setParams({}); }} />}
    </>
  );
}

function DeviceRow({ d, now, onClick }: { d: Device; now: number; onClick: () => void }) {
  const ws = useWorkspace();
  const sensors = ws.sensors.filter(s => s.device_id === d.id && s.enabled).slice(0, 4);
  return (
    <tr className="clickable" onClick={onClick}>
      <td><div style={{ fontWeight: 500 }}>{d.name}</div><div className="faint small mono ellipsis" style={{ maxWidth: 300 }}>{d.topic_base}</div></td>
      <td><Status value={deviceStatus(d)} label={d.connection === 'never_connected' ? 'Never connected' : undefined} /></td>
      <td className="hide-mobile">{ws.rooms.find(r => r.id === d.room_id)?.name ?? <span className="faint">Unassigned</span>}</td>
      <td className="hide-mobile small">{sensors.length ? sensors.map(s => <span key={s.id} style={{ marginRight: 12, whiteSpace: 'nowrap' }}><span className="faint">{metricLabel(s.metric)}</span> {formatValue(s.metric, s.last_value)}</span>) : <span className="faint">No sensors</span>}</td>
      <td className="hide-mobile faint small">{timeAgo(d.last_seen_at, now)}</td>
    </tr>
  );
}

const SKETCH_METRICS = ['temp', 'humidity', 'door', 'motion', 'gas'];

interface Created { device: Device; secret: string; configHeader: string; broker: { host: string; port: number; tls: boolean; signed?: boolean } }

export function RegisterDevice({ defaultRoom, onClose }: { defaultRoom?: string; onClose: () => void }) {
  const ws = useWorkspace();
  const nav = useNavigate();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [name, setName] = useState('');
  const [roomId, setRoomId] = useState(defaultRoom ?? ws.rooms[0]?.id ?? '');
  const [hardware, setHardware] = useState('ESP32');
  const [firmware, setFirmware] = useState<FirmwareVersion | null>(null);
  // Default: what the reference sketch measures (DHT22, reed switch, PIR, optional MQ-2)
  const [metrics, setMetrics] = useState<Set<string>>(new Set(SKETCH_METRICS));
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<Created | null>(null);
  const room = ws.rooms.find(r => r.id === roomId);
  const preview = `echo/${ws.org!.slug}/${room?.slug ?? 'unassigned'}/${slugify(name || 'device', 'device')}`;
  const toggle = (m: string) => setMetrics(s => { const n = new Set(s); if (n.has(m)) n.delete(m); else n.add(m); return n; });

  async function create() {
    setBusy(true);
    try {
      const res = await api<Created>(`/api/orgs/${ws.org!.id}/devices`, { body: { name: name.trim(), roomId: roomId || null, hardware: hardware.trim() || undefined, metrics: [...metrics], firmwareVersionId: firmware?.id } });
      setCreated(res);
      setStep(3);
      await ws.reload(['devices', 'sensors']);
    } catch (e) { toastError(e); } finally { setBusy(false); }
  }

  const footer = step === 1 ? <>
    <button className="btn" onClick={onClose}>Cancel</button>
    <button className="btn primary" disabled={!name.trim()} onClick={() => setStep(2)}>Continue<Icon name="chevron" size={14} /></button>
  </> : step === 2 ? <>
    <button className="btn" style={{ marginRight: 'auto' }} onClick={() => setStep(1)}>Back</button>
    <button className="btn primary" disabled={busy} onClick={create}>{busy && <span className="spinner" />}Register device</button>
  </> : <>
    <button className="btn" onClick={onClose}>Close</button>
    <button className="btn primary" onClick={() => { onClose(); nav(`/devices/${created!.device.id}`); }}>Open device</button>
  </>;

  return (
    <Modal wide title={step === 3 ? 'Device registered' : `Register a device · step ${step} of 2`} onClose={onClose} footer={footer}>
      {step === 1 && (
        <div className="form-grid">
          <label className="field"><span>Device name</span><input className="input" maxLength={80} value={name} onChange={e => setName(e.target.value)} placeholder="Device 2" /></label>
          <label className="field"><span>Room</span><select className="input" value={roomId} onChange={e => setRoomId(e.target.value)}>
            <option value="">No room yet</option>{ws.rooms.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select></label>
          <label className="field"><span>Hardware</span><input className="input" maxLength={80} value={hardware} onChange={e => setHardware(e.target.value)} /></label>
          <div className="field"><span>Topic namespace</span><div className="topic" style={{ padding: '7px 10px' }}>{preview}/&lt;metric&gt;</div><small>Generated automatically. Renaming or moving the device updates it, and history is kept.</small></div>
        </div>
      )}
      {step === 2 && (
        <div className="grid cols-2" style={{ alignItems: 'start' }}>
          <div className="stack">
            <h3>Device code</h3>
            <div className="code-promise">
              <Icon name="download" size={22} />
              <div>
                <strong>Nothing to upload.</strong> After you click <em>Register device</em> you get <code>{slugify(name || 'device', 'device')}.ino</code>: the same
                Echo sketch for every device, with only this device's ID and MQTT topics filled in. Download it and flash it (or paste it in Wokwi).
              </div>
            </div>
            <div className="faint small">Topics it will publish to:</div>
            <div className="topic" style={{ padding: '7px 10px' }}>{preview}/telemetry · /events · /status</div>
            <div className="faint small">The sketch reads a DHT22 (temperature, humidity), a door reed switch, a PIR motion sensor and, if you tick Gas, an MQ-2. Untick what this device doesn't have.</div>
            <details className="small"><summary className="faint">Using your own firmware instead?</summary>
              <div className="stack" style={{ marginTop: 8 }}>
                <FirmwareUpload orgId={ws.org!.id} onAnalyzed={f => { setFirmware(f); setMetrics(new Set(f.analysis.sensors.filter(s => s.confidence !== 'low').map(s => s.metric))); }} />
                {firmware && <AnalysisView a={firmware.analysis} selectable selected={metrics} onToggle={toggle} />}
              </div>
            </details>
          </div>
          <div className="stack">
            <h3>Sensors on this device</h3>
            <p className="muted small" style={{ margin: 0 }}>{firmware ? 'Pre-selected from the analysis. Adjust if needed.' : 'Pre-selected for the Echo sketch. A metric the device sends later is registered automatically.'}</p>
            <div className="stack" style={{ gap: 6 }}>
              {SENSOR_TYPES.map(t => (
                <label key={t.metric} className="check" style={{ padding: '6px 10px', border: '1px solid var(--border)', borderRadius: 'var(--radius)' }}>
                  <input type="checkbox" checked={metrics.has(t.metric)} onChange={() => toggle(t.metric)} />
                  <span style={{ flex: 1 }}>{t.label} <span className="faint small">{t.hardware.join(', ')}</span></span>
                  {!t.calibrated && <span className="badge warning" title={t.description}>raw</span>}
                  <code className="faint small">/{t.metric}</code>
                </label>
              ))}
            </div>
          </div>
        </div>
      )}
      {step === 3 && created && <ProvisionResult created={created} />}
    </Modal>
  );
}

function ProvisionResult({ created }: { created: Created }) {
  return (
    <div className="stack">
      <DeviceSketch deviceId={created.device.id} topicBase={created.device.topic_base} primary />
      <details className="advanced"><summary>Advanced: signed firmware and credentials</summary><div className="stack" style={{ marginTop: 10 }}>
      <div className="notice warn"><Icon name="key" /><div><strong>Optional signed firmware: save echo_config.h now.</strong> {created.broker.signed ? 'Its signing key' : 'The device secret'} is shown only once and stored as a hash. If it's lost, rotate it from the device page.</div></div>
      <dl className="kv">
        <dt>Device ID</dt><dd className="mono small">{created.device.id}</dd>
        <dt>MQTT broker</dt><dd><code>{created.broker.host}:{created.broker.port}</code> {created.broker.tls ? <span className="badge normal">TLS</span> : <span className="badge warning">plain TCP (development)</span>}</dd>
        <dt>{created.broker.signed ? 'Client ID' : 'Username'}</dt><dd><code>{created.device.mqtt_username}</code></dd>
        {created.broker.signed
          ? <><dt>Security</dt><dd className="small">Shared public broker: the device signs every message with the key in <code>echo_config.h</code> (ECHO_SIGN_KEY). The key is shown only now.</dd></>
          : <><dt>Secret</dt><dd className="row wrap"><code style={{ wordBreak: 'break-all' }}>{created.secret}</code><CopyButton text={created.secret} /></dd></>}
        <dt>Topic base</dt><dd><span className="topic">{created.device.topic_base}</span></dd>
      </dl>
      <div className="row between"><h3>echo_config.h</h3><div className="btn-row"><CopyButton text={created.configHeader} /><button className="btn sm" onClick={() => download('echo_config.h', created.configHeader)}><Icon name="download" size={14} />Download</button></div></div>
      <pre className="code">{created.configHeader}</pre>
      <p className="muted small" style={{ margin: 0 }}>Put this file next to <code>firmware/echo-node/echo-node.ino</code>, set your Wi-Fi credentials in it, and flash. Never commit it.</p>
      </div></details>
    </div>
  );
}
