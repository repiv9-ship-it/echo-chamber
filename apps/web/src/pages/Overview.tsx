import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { sb, publicConfig } from '../lib/supabase';
import { api } from '../lib/api';
import { useAuth, useNow, useWorkspace } from '../lib/workspace';
import { deviceStatus, timeAgo } from '../lib/format';
import type { Analysis, Device, Incident, Room, RoomObject } from '../lib/types';
import { TopBar } from '../components/Shell';
import { Icon } from '../components/icons';
import { Empty, Markdown } from '../components/ui';
import { useIsMobile } from '../lib/use-mobile';
import { useBadgeLog, type BadgeEntry } from '../lib/access-log';
import { presenceAt } from '@echo/shared';
import { toSceneObject, prefersLowPower, RoomScene, type SceneDevice } from '../three/RoomScene';
import { sceneState } from '../lib/scene-state';
import { AiVisuals, type Visual } from '../components/AiVisuals';

type Sev = 'normal' | 'warning' | 'critical' | 'offline';
const worstOf = (s: Sev[]): Sev => (s.includes('critical') ? 'critical' : s.includes('warning') ? 'warning' : s.includes('normal') ? 'normal' : 'offline');
const rank = (s: Sev) => ({ offline: 0, normal: 1, warning: 2, critical: 3 })[s];

export default function Overview() {
  const ws = useWorkspace();
  const { session } = useAuth();
  const now = useNow(30_000);
  const mobile = useIsMobile();
  const [roomId, setRoomId] = useState<string | null>(null);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const badges = useBadgeLog({ limit: 500 });

  // Default selection: the room with the worst status, then its worst device.
  const roomStatus = (r: Room): Sev => worstOf(ws.devices.filter(d => d.room_id === r.id).map(deviceStatus));
  const room = ws.rooms.find(r => r.id === roomId) ?? [...ws.rooms].sort((a, b) => rank(roomStatus(b)) - rank(roomStatus(a)))[0] ?? null;
  const roomDevices = room ? ws.devices.filter(d => d.room_id === room.id) : [];
  const device = roomDevices.find(d => d.id === deviceId)
    ?? [...roomDevices].sort((a, b) => rank(deviceStatus(b)) - rank(deviceStatus(a)))[0] ?? null;

  const name = ws.profile?.full_name?.trim().split(/\s+/)[0] || session?.user.email?.split('@')[0] || '';
  const summary = useSummary(badges.data ?? []);

  if (!ws.rooms.length && !ws.devices.length) {
    return (<><TopBar crumbs={['Overview']} /><div className="page">
      <Welcome name={name} subtitle={`Welcome to ${ws.org?.name}. Three steps to live monitoring:`} now={now} />
      <div className="grid cols-3" data-tour="dashboard">
        {[['building', 'Model a room', 'Create a building and a room. Lay it out by hand, or let it be built from a few photos.', '/infrastructure'],
          ['chip', 'Set up a device', 'An assistant shows the wiring for your board and uploads the program over USB.', '/devices/setup'],
          ['alert', 'Set thresholds', 'Choose warning and critical limits per sensor. Alerts open automatically.', '/devices']].map(([icon, t, d, to], i) => (
          <Link key={t} to={to} className="panel quick-step">
            <span className="tile-icon"><Icon name={icon} size={20} /></span>
            <div><div className="faint small">Step {i + 1}</div><h2 style={{ margin: '2px 0 4px' }}>{t}</h2><p className="muted small" style={{ margin: 0 }}>{d}</p></div>
          </Link>
        ))}
      </div>
    </div></>);
  }

  if (mobile) return <MobileHome name={name} summary={summary} now={now} badges={badges.data ?? []} />;

  return (
    <>
      <TopBar crumbs={['Overview']} />
      <div className="page dash2">
        <header className="dash2-head">
          <div className="hello">
            <h1>{greeting(now)}{name ? <>, <em>{name}</em></> : ''}</h1>
            <p className={`status-line ${summary.level}`}><span className={`dot ${summary.level}`} />{summary.headline}</p>
          </div>
          <span className="date-chip"><Icon name="calendar" size={14} />{new Date(now).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</span>
        </header>

        <div className="stat-strip" data-tour="dashboard">
          <Stat to="/devices" icon="device" label="Registered devices" value={String(summary.total)} sub={`${summary.total - summary.online} offline`} />
          <Stat to="/monitoring" icon="wifi" label="Online now" value={`${summary.online} / ${summary.total}`} ratio={summary.total ? summary.online / summary.total : 0} tone={summary.online < summary.total ? 'warning' : 'normal'} />
          <Stat to="/infrastructure" icon="room" label="Rooms" value={String(ws.rooms.length)} sub={summary.roomsWithIssues ? `${summary.roomsWithIssues} with alerts` : summary.roomsOffline ? `${summary.roomsOffline} offline` : 'all normal'} tone={summary.roomsWithIssues ? 'warning' : undefined} />
          <Stat to="/infrastructure" icon="building" label="Buildings" value={String(ws.sites.length)} sub={`${ws.rooms.filter(r => !r.site_id).length ? `${ws.rooms.filter(r => !r.site_id).length} room(s) unassigned` : 'all rooms assigned'}`} />
          <Stat to="/access" icon="user" label="People inside" value={String(summary.peopleInside)} sub="from badge scans" live />
        </div>

        <div className="dash2-grid">
          <div className="dash2-main">
            <section>
              <div className="dash2-title-row"><h2 className="dash2-title"><Icon name="overview" size={16} />Rooms overview</h2><Link to="/infrastructure" className="link-more">View all<Icon name="chevron" size={12} /></Link></div>
              <div className="room-cards">
                {summary.rooms.map(r => (
                  <button key={r.room.id} className={`room-card ${r.level} ${room?.id === r.room.id ? 'selected' : ''}`} onClick={() => { setRoomId(r.room.id); setDeviceId(null); }}>
                    <div className="room-card-top"><span className={`room-ico ${r.level}`}><Icon name="cube" size={18} /></span><strong className="ellipsis">{r.room.name}</strong><span className={`pill ${r.level}`}>{LEVEL_LABEL[r.level]}</span></div>
                    <div className={`room-card-values ${r.level === 'offline' ? 'stale' : ''}`} title={r.level === 'offline' ? 'Last readings: every device in this room is offline' : undefined}>
                      {r.temp != null && <span><Icon name="thermo" size={15} />{r.temp.toFixed(1)} °C</span>}
                      {r.hum != null && <span><Icon name="drop" size={15} />{Math.round(r.hum)} %</span>}
                      {r.temp == null && r.hum == null && <span className="faint">No readings</span>}
                      {r.level === 'offline' && (r.temp != null || r.hum != null) && <span className="stale-note">last</span>}
                    </div>
                    <div className="room-card-foot faint small"><span>{r.devices} device{r.devices === 1 ? '' : 's'}{r.offline ? ` · ${r.offline} offline` : ''}{r.inside ? ` · ${r.inside} inside` : ''}</span>{r.alerts > 0 && <span className={`alert-count ${r.alertLevel}`}><Icon name="alert" size={12} />{r.alerts}</span>}</div>
                  </button>
                ))}
              </div>
            </section>
            <RoomPanel room={room} devices={roomDevices} selected={device?.id ?? null} onSelect={setDeviceId} />
          </div>
          <aside className="dash2-side">
            <Attention now={now} />
            <AiMini room={room} device={device} />
            <QuickActions room={room} />
          </aside>
        </div>
      </div>
    </>
  );
}

function Welcome({ name, subtitle, now }: { name: string; subtitle: string; now: number }) {
  return <div className="welcome"><div><h1>{greeting(now)}{name ? `, ${name}` : ''}</h1><p>{subtitle}</p></div></div>;
}

const LEVEL_LABEL: Record<Sev | 'empty', string> = { normal: 'Normal', warning: 'Warning', critical: 'Critical', offline: 'Offline', empty: 'No devices' };
const greeting = (now: number) => { const h = new Date(now).getHours(); return h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; };

/** Everything the dashboard needs, in plain numbers: one source for desktop and phone. */
function useSummary(badges: BadgeEntry[]) {
  const ws = useWorkspace();
  return useMemo(() => {
    const total = ws.devices.length;
    const online = ws.devices.filter(d => d.connection === 'online').length;
    const crit = ws.incidents.filter(i => i.severity === 'critical').length;
    const warn = ws.incidents.length - crit;
    const avg = (vals: (number | null)[]) => { const v = vals.filter((x): x is number => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
    const rooms = ws.rooms.map(room => {
      const ds = ws.devices.filter(d => d.room_id === room.id);
      const ids = new Set(ds.map(d => d.id));
      const sensors = ws.sensors.filter(s => ids.has(s.device_id) && s.enabled);
      const level: Sev | 'empty' = ds.length ? worstOf(ds.map(deviceStatus)) : 'empty';
      return { room, level, devices: ds.length, offline: ds.filter(d => d.connection !== 'online').length,
        temp: avg(sensors.filter(s => s.metric === 'temp').map(s => s.last_value)), hum: avg(sensors.filter(s => s.metric === 'humidity').map(s => s.last_value)),
        inside: presenceAt(badges, room.id).inside.length,
        alerts: ws.incidents.filter(i => i.room_id === room.id).length,
        alertLevel: ws.incidents.some(i => i.room_id === room.id && i.severity === 'critical') ? 'critical' : 'warning' };
    }).sort((a, b) => rank(b.level === 'empty' ? 'offline' : b.level) - rank(a.level === 'empty' ? 'offline' : a.level) || a.room.name.localeCompare(b.room.name));
    const level: Sev = crit ? 'critical' : warn ? 'warning' : online < total ? 'offline' : 'normal';
    const headline = crit ? `${crit} critical alert${crit > 1 ? 's need' : ' needs'} attention`
      : warn ? `${warn} warning${warn > 1 ? 's' : ''} open, everything else is fine`
      : online < total ? `All good, but ${total - online} device${total - online > 1 ? 's are' : ' is'} offline`
      : 'Everything is running normally';
    return { total, online, crit, warn, rooms, level, headline,
      roomsWithIssues: rooms.filter(r => r.level === 'warning' || r.level === 'critical').length,
      roomsOffline: rooms.filter(r => r.level === 'offline').length,
      peopleInside: rooms.reduce((n, r) => n + r.inside, 0) };
  }, [ws.devices, ws.incidents, ws.rooms, ws.sensors, badges]);
}
type Summary = ReturnType<typeof useSummary>;

function Stat({ to, icon, label, value, sub, tone, ratio, live }: { to: string; icon: string; label: string; value: string; sub?: string; tone?: Sev; ratio?: number; live?: boolean }) {
  return (
    <Link to={to} className={`stat ${tone ?? ''}`}>
      <span className="stat-ico"><Icon name={icon} size={20} /></span>
      <span className="stat-body">
        <span className="stat-label">{label}</span>
        <span className="stat-value">{value}</span>
        {ratio != null ? <span className="stat-meter" aria-hidden="true"><span style={{ width: `${Math.round(ratio * 100)}%` }} /></span>
          : sub && <span className="stat-sub">{live && <span className="dot live" />}{sub}</span>}
      </span>
    </Link>
  );
}

/** Real shortcuts only: each one opens an existing screen or form. */
function QuickActions({ room }: { room: Room | null }) {
  const ws = useWorkspace();
  const items = [
    ws.canEdit && { to: `/devices/setup${room ? `?room=${room.id}` : ''}`, icon: 'chip', label: 'Set up a device' },
    ws.canEdit && room && { to: `/rooms/${room.id}`, icon: 'layers', label: 'Edit layout' },
    { to: '/reports', icon: 'report', label: 'Report' },
    { to: '/access', icon: 'badge', label: 'Who was here' }
  ].filter(Boolean) as { to: string; icon: string; label: string }[];
  return (
    <section className="panel quick-actions">
      <header className="dash-head"><h2>Quick actions</h2></header>
      <div className="qa-grid">{items.map(i => <Link key={i.label} to={i.to}><Icon name={i.icon} size={18} />{i.label}</Link>)}</div>
    </section>
  );
}

/** Open alerts, worst first: the one list that says what to do next. */
function Attention({ now }: { now: number }) {
  const ws = useWorkspace();
  const nav = useNavigate();
  const [tab, setTab] = useState<'open' | 'resolved'>('open');
  const [resolved, setResolved] = useState<Incident[] | null>(null);
  useEffect(() => {
    if (tab !== 'resolved' || !ws.org) return;
    let alive = true;
    void sb().from('incidents').select('*').eq('org_id', ws.org.id).eq('status', 'resolved').order('resolved_at', { ascending: false }).limit(6)
      .then(r => { if (alive) setResolved((r.data ?? []) as Incident[]); });
    return () => { alive = false; };
  }, [tab, ws.org?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = [...ws.incidents].sort((a, b) => (a.severity === b.severity ? Date.parse(b.last_seen_at) - Date.parse(a.last_seen_at) : a.severity === 'critical' ? -1 : 1));
  return (
    <section className="panel attention">
      <header className="dash-head"><h2 className="row"><Icon name="alert" size={16} className="gold" />Needs attention</h2><Link to="/incidents" className="link-more">View all<Icon name="chevron" size={12} /></Link></header>
      <div className="seg" role="tablist">
        <button role="tab" aria-selected={tab === 'open'} className={tab === 'open' ? 'on' : ''} onClick={() => setTab('open')}>Open <b>{list.length}</b></button>
        <button role="tab" aria-selected={tab === 'resolved'} className={tab === 'resolved' ? 'on' : ''} onClick={() => setTab('resolved')}>Recently resolved</button>
      </div>
      {tab === 'resolved' ? (
        resolved == null ? <div className="skeleton-list"><i /><i /><i /></div>
          : resolved.length === 0 ? <div className="faint small" style={{ padding: 16 }}>Nothing resolved yet.</div>
          : <ul className="attention-list">{resolved.map(i => (
            <li key={i.id}><button onClick={() => nav(`/incidents?id=${i.id}`)}>
              <span className="sev-bar resolved" />
              <span className="attention-text"><strong className="ellipsis">{i.title}</strong>
                <span className="faint small">{ws.rooms.find(r => r.id === i.room_id)?.name ?? 'No room'} · resolved {timeAgo(i.resolved_at, now)}</span></span>
              <Icon name="chevron" size={14} />
            </button></li>))}</ul>
      ) : list.length === 0 ? (
        <div className="all-clear"><span className="all-clear-ico"><Icon name="check" size={22} /></span><div><strong>Nothing to do</strong><div className="faint small">No open alerts. New ones appear here first.</div></div></div>
      ) : (
        <ul className="attention-list">
          {list.slice(0, 6).map(i => (
            <li key={i.id}><button onClick={() => nav(`/incidents?id=${i.id}`)}>
              <span className={`sev-bar ${i.severity}`} />
              <span className="attention-text"><strong className="ellipsis">{i.title}</strong>
                <span className="faint small">{ws.rooms.find(r => r.id === i.room_id)?.name ?? 'No room'} · {timeAgo(i.opened_at, now)}{i.status === 'acknowledged' ? ' · acknowledged' : ''}</span></span>
              <Icon name="chevron" size={14} />
            </button></li>
          ))}
          {list.length > 6 && <li className="faint small" style={{ padding: '8px 14px' }}>+ {list.length - 6} more</li>}
        </ul>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ phone home screen
function MobileHome({ name, summary, now, badges }: { name: string; summary: Summary; now: number; badges: BadgeEntry[] }) {
  const ws = useWorkspace();
  const nav = useNavigate();
  const alerts = [...ws.incidents].sort((a, b) => (a.severity === b.severity ? Date.parse(b.last_seen_at) - Date.parse(a.last_seen_at) : a.severity === 'critical' ? -1 : 1));
  const [roomId, setRoomId] = useState<string | null>(null);
  const focus = summary.rooms.find(r => r.room.id === roomId) ?? summary.rooms[0];
  const focusDevices = focus ? ws.devices.filter(d => d.room_id === focus.room.id) : [];
  const lastScans = [...badges].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 3);
  return (
    <>
    <TopBar crumbs={['Home']} />
    <div className="m-screen">
      <header className="m-largetitle">
        <span className="faint">{greeting(now)}{name ? `, ${name}` : ''}</span>
        <h1>{ws.org?.name}</h1>
      </header>

      <Link to={alerts.length ? '/incidents' : '/devices'} className={`m-hero ${summary.level}`}>
        <span className="m-hero-ico"><Icon name={summary.level === 'normal' ? 'check' : 'alert'} size={26} /></span>
        <span className="m-hero-text"><strong>{summary.headline}</strong>
          <span>Tap to {alerts.length ? 'review the alerts' : 'see your devices'}</span></span>
      </Link>

      <div className="m-kpis" data-tour="dashboard">
        <Link to="/devices" className={summary.online < summary.total ? 'warning' : ''}><Icon name="wifi" size={18} /><b>{summary.online}<small>/{summary.total}</small></b><span>Devices online</span></Link>
        <Link to="/incidents" className={summary.crit ? 'critical' : summary.warn ? 'warning' : ''}><Icon name="alert" size={18} /><b>{summary.crit + summary.warn}</b><span>{summary.crit ? `${summary.crit} critical` : 'Open alerts'}</span></Link>
        <Link to="/infrastructure"><Icon name="room" size={18} /><b>{ws.rooms.length}</b><span>{ws.sites.length} building{ws.sites.length === 1 ? '' : 's'}</span></Link>
        <Link to="/access"><Icon name="user" size={18} /><b>{summary.peopleInside}</b><span>People inside</span></Link>
      </div>

      <section className="m-section">
        <div className="m-section-head"><h2>Rooms</h2><Link to="/infrastructure">All rooms</Link></div>
        <div className="m-rooms">
          {summary.rooms.map(r => (
            <button key={r.room.id} className={`m-room ${r.level} ${focus?.room.id === r.room.id ? 'on' : ''}`} onClick={() => setRoomId(r.room.id)}>
              <span className="m-room-top"><strong>{r.room.name}</strong><span className={`m-badge ${r.level}`}>{LEVEL_LABEL[r.level]}</span></span>
              <span className={`m-room-vals ${r.level === 'offline' ? 'stale' : ''}`}>
                {r.temp != null ? <span><Icon name="thermo" size={14} />{r.temp.toFixed(1)}°</span> : null}
                {r.hum != null ? <span><Icon name="drop" size={14} />{Math.round(r.hum)}%</span> : null}
                {r.temp == null && r.hum == null && <span className="faint">No readings</span>}
              </span>
              <span className="m-room-foot">{r.devices} device{r.devices === 1 ? '' : 's'}{r.alerts ? <em className={r.alertLevel}>{r.alerts} alert{r.alerts > 1 ? 's' : ''}</em> : null}</span>
            </button>
          ))}
        </div>
      </section>

      {focus && (
        <section className="m-section">
          <div className="m-section-head"><h2>{focus.room.name}</h2><Link to={`/rooms/${focus.room.id}`}>Open</Link></div>
          <RoomPanel room={focus.room} devices={focusDevices} selected={null} onSelect={id => nav(`/devices/${id}`)} compact />
        </section>
      )}

      {alerts.length > 0 && (
        <section className="m-section">
          <div className="m-section-head"><h2>Alerts</h2><Link to="/incidents">See all</Link></div>
          <ul className="m-list">
            {alerts.slice(0, 3).map(i => (
              <li key={i.id}><button onClick={() => nav(`/incidents?id=${i.id}`)}>
                <span className={`m-ico ${i.severity}`}><Icon name="alert" size={18} /></span>
                <span className="m-row-text"><strong>{i.title}</strong><span>{ws.rooms.find(r => r.id === i.room_id)?.name ?? 'No room'} · {timeAgo(i.opened_at, now)}</span></span>
                <Icon name="chevron" size={16} className="m-chevron" />
              </button></li>
            ))}
          </ul>
        </section>
      )}

      {lastScans.length > 0 && (
        <section className="m-section">
          <div className="m-section-head"><h2>Badge scans</h2><Link to="/access">Access log</Link></div>
          <ul className="m-list">
            {lastScans.map((b, i) => (
              <li key={i}><Link to="/access">
                <span className={`m-ico ${b.direction === 'in' ? 'normal' : b.direction === 'out' ? 'offline' : 'warning'}`}><Icon name={b.direction === 'out' ? 'exit' : b.direction === 'in' ? 'enter' : 'badge'} size={18} /></span>
                <span className="m-row-text"><strong>{b.person ?? 'Unknown badge'}</strong><span>{b.direction === 'in' ? 'entered' : b.direction === 'out' ? 'left' : b.direction === 'denied' ? 'was refused at' : 'scanned'} {ws.rooms.find(r => r.id === b.roomId)?.name ?? ''} · {timeAgo(b.at, now)}</span></span>
                <Icon name="chevron" size={16} className="m-chevron" />
              </Link></li>
            ))}
          </ul>
        </section>
      )}

      <Link to="/assistant" className="m-ask"><Icon name="spark" size={18} />Ask the AI about your rooms…</Link>
    </div>
    </>
  );
}

// ------------------------------------------------------------------ live 3D room
function RoomPanel({ room, devices, selected, onSelect, compact }: { room: Room | null; devices: Device[]; selected: string | null; onSelect: (id: string) => void; compact?: boolean }) {
  const ws = useWorkspace();
  const nav = useNavigate();
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<RoomScene | null>(null);
  const [objects, setObjects] = useState<RoomObject[]>([]);
  const [failed, setFailed] = useState(false);
  const [gen, setGen] = useState(0); // bumps when a new scene is created, so objects/devices are applied to it
  const lowPower = ws.profile?.preferences?.lowPower3d ?? prefersLowPower();

  useEffect(() => {
    if (!room) return;
    let alive = true;
    void sb().from('room_objects').select('*').eq('room_id', room.id).then(r => { if (alive) setObjects((r.data ?? []) as RoomObject[]); });
    return () => { alive = false; };
  }, [room?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!host.current || !room) return;
    let s: RoomScene;
    try { s = new RoomScene(host.current, lowPower); } catch { setFailed(true); return; }
    scene.current = s;
    s.setRoom(Number(room.width_m), Number(room.depth_m), Number(room.height_m), room.plan);
    setGen(g => g + 1);
    return () => { s.dispose(); scene.current = null; };
  }, [room?.id, lowPower]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    scene.current?.setObjects(objects.map(toSceneObject));
  }, [objects, gen]);
  const sceneDevices: SceneDevice[] = useMemo(() => devices.map(d => ({ id: d.id, name: d.name, status: deviceStatus(d), x: Number(d.pos_x), y: Number(d.pos_y), z: Number(d.pos_z), rotation: Number(d.rotation_y), placed: d.placed })), [devices]);
  useEffect(() => { scene.current?.setDevices(sceneDevices); }, [sceneDevices, objects, gen]);
  useEffect(() => { scene.current?.select(selected); }, [selected, sceneDevices, gen]);
  const live = useMemo(() => sceneState(devices, ws.sensors, objects), [devices, ws.sensors, objects]);
  useEffect(() => { scene.current?.setDoors(live.openDoors); scene.current?.setRisk(live.risk); }, [live, gen]);
  useEffect(() => {
    const s = scene.current;
    if (s) s.onSelect = sel => { if (sel?.type === 'device') onSelect(sel.id); };
  }, [onSelect, gen]);

  const firstUnplaced = devices.find(d => !d.placed);
  const [view, setView] = useState<'3d' | 'plan'>('3d');
  const panel = useRef<HTMLElement>(null);
  const [full, setFull] = useState(false);
  useEffect(() => { const on = () => setFull(document.fullscreenElement === panel.current); document.addEventListener('fullscreenchange', on); return () => document.removeEventListener('fullscreenchange', on); }, []);
  useEffect(() => { if (view === 'plan') scene.current?.topView(); else scene.current?.frameCamera(); }, [view, gen]);
  const toggleFull = () => { if (document.fullscreenElement) void document.exitFullscreen(); else void panel.current?.requestFullscreen?.(); };
  return (
    <section className={`panel dash-panel room-panel ${full ? 'is-full' : ''} ${compact ? 'compact' : ''}`} ref={panel}>
      <header className="dash-head">
        <h2 className="ellipsis row"><Icon name="cube" size={16} className="gold" />{room ? `${room.name} — ${view === 'plan' ? 'Floor plan' : '3D view'}` : '3D view'}</h2>
        {room && <span className={`live-badge ${ws.live ? '' : 'off'}`}><span className="dot" />{ws.live ? 'Live' : 'Reconnecting'}</span>}
        <span className="spacer" />
        {room && <div className="seg sm" role="tablist" aria-label="View">
          <button role="tab" aria-selected={view === '3d'} className={view === '3d' ? 'on' : ''} onClick={() => setView('3d')}><Icon name="cube" size={13} />3D</button>
          <button role="tab" aria-selected={view === 'plan'} className={view === 'plan' ? 'on' : ''} onClick={() => setView('plan')}><Icon name="layers" size={13} />Floor plan</button>
        </div>}
        {room && <button className="btn ghost icon sm" onClick={toggleFull} title={full ? 'Exit full screen' : 'Full screen'} aria-label={full ? 'Exit full screen' : 'Full screen'}><Icon name="zoom" size={15} /></button>}
        {room && <Link to={`/rooms/${room.id}`} className="btn ghost sm" title="Open the room page">Open room<Icon name="chevron" size={12} /></Link>}
      </header>
      {!room ? <Empty title="No room selected">Create a room to see it in 3D.</Empty> : failed
        ? <Empty title="3D unavailable">WebGL is disabled in this browser.</Empty>
        : <div className="mini-scene" ref={host}>
            {firstUnplaced && <div className="scene-note">{devices.filter(d => !d.placed).length} device(s) not placed yet</div>}
            <div className="scene-legend"><span><span className="dot normal" />Normal</span><span><span className="dot warning" />Warning</span><span><span className="dot critical" />Critical</span><span><span className="dot offline" />Offline</span></div>
          </div>}
      {room && (
        <footer className="scene-tools">
          {ws.canEdit && <button onClick={() => nav(`/devices/setup?room=${room.id}`)}><Icon name="plus" size={16} />Add device</button>}
          {ws.canEdit && <button onClick={() => nav(`/rooms/${room.id}`)}><Icon name="layers" size={16} />Edit layout</button>}
          {ws.canEdit && firstUnplaced && <button onClick={() => nav(`/rooms/${room.id}?place=${firstUnplaced.id}`)}><Icon name="pin" size={16} />Place device</button>}
          <button onClick={() => { setView('3d'); scene.current?.frameCamera(); }}><Icon name="rotate" size={16} />Reset view</button>
        </footer>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ AI assistant (mini)
function AiMini({ room, device }: { room: Room | null; device: Device | null }) {
  const ws = useWorkspace();
  const [input, setInput] = useState('');
  const [turn, setTurn] = useState<{ q: string; a?: string; error?: string; conversationId?: string | null; visuals?: Visual[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const configured = publicConfig?.ai.configured ?? false;
  const where = room ? ` in ${room.name}` : '';
  const prompts = [
    { label: 'What happened today?', q: `What happened${where} today? Mention any alerts and when they occurred.` },
    { label: 'Show me trends', q: `Summarize the last 6 hours of sensor trends${device ? ` for ${device.name}` : where}.` },
    { label: 'Why this alert?', q: ws.incidents[0] ? `Why was the alert "${ws.incidents[0].title}" raised, and what should I check?` : 'Are there any risks in the current readings?' }
  ];
  const send = async (q: string) => {
    if (!q.trim() || busy) return;
    setBusy(true); setInput('');
    const conversationId = turn?.conversationId ?? undefined;
    setTurn({ q, conversationId });
    try {
      const row = await api<Analysis>('/api/ai/chat', { body: { orgId: ws.org!.id, conversationId, message: q } });
      setTurn({ q, a: row.answer, conversationId: row.conversation_id, visuals: row.context?.visuals });
    } catch (e) { setTurn({ q, error: e instanceof Error ? e.message : String(e), conversationId }); } finally { setBusy(false); }
  };
  return (
    <section className="panel dash-panel ai-mini">
      <header className="dash-head"><h2 className="row"><Icon name="spark" size={16} className="ai-ico" />AI Assistant</h2>
        <span className={`live-badge ${configured ? '' : 'off'}`}><span className="dot" />{configured ? 'Online' : 'Not configured'}</span></header>
      <div className="ai-body">
        {!turn ? <div className="faint small">Ask about your rooms, devices and alerts. Answers use only this workspace's data.</div> : (<>
          <div className="bubble me">{turn.q}</div>
          <div className="bubble bot">{busy ? <span className="faint">Thinking…</span> : turn.error ? <span style={{ color: 'var(--crit)' }}>{turn.error}</span> : <Markdown text={turn.a ?? ''} />}</div>
          {!busy && turn.visuals && <AiVisuals visuals={turn.visuals} compact />}
          {turn.conversationId && !busy && <Link to={`/assistant?c=${turn.conversationId}`} className="small">Continue in Assistant</Link>}
        </>)}
      </div>
      <div className="ai-chips">{prompts.map(p => <button key={p.label} disabled={!configured || busy} onClick={() => void send(p.q)}>{p.label}</button>)}</div>
      <form className="ai-input" onSubmit={e => { e.preventDefault(); void send(input); }}>
        <input value={input} onChange={e => setInput(e.target.value)} placeholder={configured ? 'Ask anything…' : 'AI not configured on the server'} disabled={!configured || busy} aria-label="Ask the assistant" />
        <button className="btn primary icon" disabled={!configured || busy || !input.trim()} aria-label="Send"><Icon name="send" size={16} /></button>
      </form>
    </section>
  );
}

