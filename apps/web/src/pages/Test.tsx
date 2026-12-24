/**
 * Runs a device's Wokwi simulation next to what the platform receives from it. One at a time on this page: Wokwi slows
 * down until it stops when several run in the same page. Others can run in windows of their own.
 */
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useNow, useWorkspace } from '../lib/workspace';
import { deviceStatus, formatValue, metricLabel, timeAgo } from '../lib/format';
import { simulated, simulationOf } from '../lib/simulations';
import { TopBar } from '../components/Shell';
import { Empty, Panel, Status } from '../components/ui';
import { Icon } from '../components/icons';

const TRY: [string, string, string][] = [
  ['thermo', 'Too hot', 'Click the white DHT22 sensor and drag the temperature above 32 °C. The red LED and the buzzer start, and a critical alert opens here.'],
  ['door', 'Open the door', 'Click the slide switch.'],
  ['motion', 'Somebody moves', 'Click the PIR sensor, then “Simulate motion”.'],
  ['badge', 'Use a badge', 'Click the blue MFRC522 reader and choose a card. Blue, green and yellow are known; any other card raises an unknown badge.']
];

export default function TestPage() {
  const ws = useWorkspace();
  const now = useNow(1000);
  const [params, setParams] = useSearchParams();
  const [opened, setOpened] = useState<string[]>([]);
  const [blocked, setBlocked] = useState(false);
  const devices = simulated(ws.org, ws.devices).sort((a, b) => a.name.localeCompare(b.name));
  const device = devices.find(d => d.id === params.get('device')) ?? devices[0];
  if (!device) return <><TopBar crumbs={['Test']} /><div className="page"><Empty title="No simulations">None of the devices in this workspace has a Wokwi simulation.</Empty></div></>;

  const room = ws.rooms.find(r => r.id === device.room_id);
  const sensors = ws.sensors.filter(s => s.device_id === device.id && s.enabled);
  const alerts = ws.incidents.filter(i => i.device_id === device.id);
  const open = (id: string) => {
    const w = window.open(simulationOf(ws.org, id)!, `sim-${id}`, 'popup,width=900,height=640');
    if (w) { w.opener = null; setOpened(o => o.includes(id) ? o : [...o, id]); }
    setBlocked(!w);
  };

  return (
    <>
      <TopBar crumbs={['Test']} />
      <div className="page">
        <div className="page-head"><div>
          <h1>Test with simulated devices</h1>
          <p>Each device here is an ESP32 simulated in Wokwi. It sends its readings over the internet, like a real board.</p>
        </div></div>
        <div className="tabs" role="tablist" aria-label="Device">
          {devices.map(d => <button key={d.id} role="tab" aria-selected={d.id === device.id} className={d.id === device.id ? 'active' : ''} onClick={() => setParams({ device: d.id }, { replace: true })}>
            <span className={`dot ${deviceStatus(d)}`} style={{ marginRight: 7 }} />{d.name}</button>)}
        </div>
        <div className="notice big sim-start"><Icon name="play" size={20} /><div style={{ flex: 1, minWidth: 220 }}><strong>Press the green ▶ in the simulation below.</strong> The first readings arrive after about a minute. Keep this page in view: browsers slow down hidden pages.</div></div>
        <div className="sim-layout">
          <Panel title={device.name} sub={room?.name} flush actions={<button className="btn sm" onClick={() => open(device.id)}><Icon name="zoom" size={14} />Own window</button>}>
            <iframe key={device.id} className="sim-frame" title={`Simulation of ${device.name}`} src={`${simulationOf(ws.org, device.id)}?view=diagram`} allow="autoplay" referrerPolicy="strict-origin-when-cross-origin" />
          </Panel>
          <div className="stack" style={{ gap: 16 }}>
            <Panel title="Received by the platform" actions={<Status value={deviceStatus(device)} />} flush>
              <div className="metric-grid sim-metrics">{sensors.map(s => (
                <div key={s.id} className="metric-tile">
                  <div className="faint small row"><span className={`dot ${device.connection === 'online' ? s.severity : 'offline'}`} />{metricLabel(s.metric)}</div>
                  <div className="v">{formatValue(s.metric, s.last_value)}</div>
                  <div className="faint small">{s.last_at ? timeAgo(s.last_at, now) : 'no reading yet'}</div>
                </div>
              ))}</div>
              {alerts.length > 0 && <ul className="list">{alerts.map(a => <li key={a.id}><Status value={a.severity} /><Link style={{ flex: 1 }} to={`/incidents?id=${a.id}`}>{a.title}</Link></li>)}</ul>}
              {room && <div className="sim-foot"><Link className="btn sm" to={`/rooms/${room.id}`} target="_blank"><Icon name="cube" size={14} />See it in the 3D room</Link></div>}
            </Panel>
            <Panel title="Things to try" flush>
              <ul className="list">{TRY.map(([icon, title, text]) => <li key={title}><Icon name={icon} size={18} /><div style={{ flex: 1 }}><strong>{title}</strong><div className="muted small">{text}</div></div></li>)}</ul>
            </Panel>
            {devices.length > 1 && <Panel title="Run more devices at once" sub="each in its own window" flush>
              {blocked && <div className="notice warn small" style={{ margin: 12 }}><Icon name="alert" size={14} /><span>The browser blocked the window. Allow pop-ups for this site and try again.</span></div>}
              <ul className="list">{devices.filter(d => d.id !== device.id).map(d => <li key={d.id}><span className={`dot ${deviceStatus(d)}`} /><span style={{ flex: 1 }}>{d.name}</span><button className="btn sm" onClick={() => open(d.id)}>{opened.includes(d.id) ? 'Open again' : 'Open'}</button></li>)}</ul>
            </Panel>}
          </div>
        </div>
      </div>
    </>
  );
}
