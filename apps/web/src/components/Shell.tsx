import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAuth, useWorkspace } from '../lib/workspace';
import { sb } from '../lib/supabase';
import { applyLook } from '../lib/theme';
import { HelpButton } from './Help';
import { deviceStatus } from '../lib/format';
import { Icon } from './icons';
import { CriticalAlarm } from './CriticalAlarm';
import { useLive } from '../lib/live';
import { simulated } from '../lib/simulations';

interface NavItem { to: string; label: string; icon: string; end?: boolean; badge?: 'alerts' | 'cases'; also?: string }
const NAV_GROUPS: { title: string; items: NavItem[] }[] = [
  { title: '', items: [{ to: '/', label: 'Overview', icon: 'home', end: true }] },
  { title: 'Spaces', items: [
    { to: '/infrastructure', label: 'Buildings & rooms', icon: 'building', also: '/rooms' },
    { to: '/devices', label: 'Devices', icon: 'device' },
    { to: '/monitoring', label: 'Live monitoring', icon: 'monitor' }] },
  { title: 'Safety', items: [
    { to: '/incidents', label: 'Alerts', icon: 'alert', badge: 'alerts' },
    { to: '/access', label: 'Access & security', icon: 'shield', badge: 'cases' }] },
  { title: 'Insight', items: [
    { to: '/assistant', label: 'AI assistant', icon: 'spark' },
    { to: '/reports', label: 'Reports', icon: 'report' }] },
  { title: 'Account', items: [{ to: '/settings', label: 'Settings', icon: 'settings' }] }
];
const NAV = NAV_GROUPS.flatMap(g => g.items);
/** Phone tab bar; everything else is in the "More" sheet. */
const MOBILE_TABS = [
  { to: '/', label: 'Home', icon: 'home', end: true },
  { to: '/infrastructure', label: 'Rooms', icon: 'room', also: ['/rooms'] },
  { to: '/devices', label: 'Devices', icon: 'device' },
  { to: '/incidents', label: 'Alerts', icon: 'alert', badge: true }
];

export function Shell() {
  const ws = useWorkspace();
  const { session } = useAuth();
  const deaf = useLive();
  const canTest = simulated(ws.org, ws.devices).length > 0;
  const loc = useLocation();
  const openCount = ws.incidents.length;
  const critical = ws.incidents.some(i => i.severity === 'critical');
  const [more, setMore] = useState(false);
  const tabActive = (t: (typeof MOBILE_TABS)[number]) => (t.end ? loc.pathname === t.to : loc.pathname.startsWith(t.to)) || ('also' in t && t.also!.some(p => loc.pathname.startsWith(p)));
  const moreActive = !MOBILE_TABS.some(tabActive);
  useEffect(() => { window.scrollTo(0, 0); setMore(false); }, [loc.pathname]);
  const name = ws.profile?.full_name?.trim() || session?.user.email?.split('@')[0] || 'You';

  return (
    <div className="shell">
      <aside className="sidebar" aria-label="Main navigation">
        <div className="brand">
          <span className="brand-mark"><Icon name="hex" size={22} /></span>
          <span className="brand-text"><strong>Echo Chamber</strong><small>Infrastructure command center</small></span>
        </div>
        {ws.org && (
          <div className="ws-card">
            <span className="ws-ico"><Icon name="building" size={16} /></span>
            <span className="ws-meta">
              {ws.memberships.length > 1
                ? <select aria-label="Workspace" value={ws.org.id} onChange={e => ws.switchOrg(e.target.value)}>
                    {ws.memberships.map(m => <option key={m.org_id} value={m.org_id}>{m.organizations.name}</option>)}
                  </select>
                : <strong className="ellipsis">{ws.org.name}</strong>}
              <small>{ws.sites.length} building{ws.sites.length === 1 ? '' : 's'} · {ws.rooms.length} room{ws.rooms.length === 1 ? '' : 's'}</small>
            </span>
          </div>
        )}
        {canTest && <NavLink to="/test" className="btn primary test-btn"><Icon name="play" size={16} />Test</NavLink>}
        <nav className="nav">
          {NAV_GROUPS.map(g => <div key={g.title} className="nav-group" role="group" aria-label={g.title || undefined}>
            {g.title && <div className="nav-section">{g.title}</div>}
            {g.items.map(n => (
              <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => (isActive || (n.also && loc.pathname.startsWith(n.also)) ? 'active' : '')}>
                <Icon name={n.icon} size={18} />{n.label}<Count of={n.badge} />
              </NavLink>
            ))}
          </div>)}
        </nav>
        <div className="sidebar-foot">
          <NavLink to="/settings" className="user-card">
            <span className="avatar">{name.slice(0, 1).toUpperCase()}</span>
            <span className="user-meta"><strong className="ellipsis">{name}</strong><small>{ws.org?.name} · {ws.role}</small></span>
            <Icon name="chevron" size={14} />
          </NavLink>
          <div className="row between" style={{ padding: '6px 4px 0' }}>
            <span className="row small faint"><span className={`dot ${ws.live ? 'online' : 'offline'}`} />{ws.live ? 'Live updates' : 'Reconnecting…'}</span>
            <button className="btn ghost sm" onClick={() => sb().auth.signOut()}><Icon name="logout" size={14} />Logout</button>
          </div>
        </div>
      </aside>
      <div className="main"><div className="route" key={loc.pathname}><Outlet /></div></div>
      <CriticalAlarm />
      {deaf && <div className="notice warn small" role="status" style={{ position: 'fixed', left: '50%', bottom: 84, transform: 'translateX(-50%)', zIndex: 60, maxWidth: 'calc(100vw - 24px)' }}><Icon name="alert" size={14} /><span>The online server is not listening to your devices right now. Trying again…</span></div>}
      <nav className="bottom-nav" aria-label="Main navigation">
        {MOBILE_TABS.map(n => (
          <NavLink key={n.to} to={n.to} end={n.end} className={() => (tabActive(n) ? 'active' : '')} onClick={() => setMore(false)}>
            <span className="tab-ico"><Icon name={n.icon} size={22} />{n.badge && openCount > 0 && <span className={`count ${critical ? '' : 'warn'}`}>{openCount}</span>}</span>{n.label}
          </NavLink>
        ))}
        <button className={more || moreActive ? 'active' : ''} onClick={() => setMore(m => !m)} aria-expanded={more}>
          <span className="tab-ico"><Icon name="more" size={22} />{ws.openCases > 0 && <span className="count warn">{ws.openCases}</span>}</span>More
        </button>
      </nav>
      {more && (
        <>
          <div className="sheet-backdrop" onClick={() => setMore(false)} />
          <div className="sheet" role="dialog" aria-label="More">
            <div className="sheet-grip" />
            <NavLink to="/settings" className="sheet-user" onClick={() => setMore(false)}>
              <span className="avatar">{name.slice(0, 1).toUpperCase()}</span>
              <span className="user-meta"><strong className="ellipsis">{name}</strong><small>{ws.org?.name} · {ws.role}</small></span>
              <span className={`dot ${ws.live ? 'online' : 'offline'}`} />
            </NavLink>
            {canTest && <NavLink to="/test" className="btn primary test-btn" onClick={() => setMore(false)}><Icon name="play" size={16} />Test</NavLink>}
            <div className="sheet-grid">
              {NAV.filter(n => !MOBILE_TABS.some(t => t.to === n.to)).map(n => (
                <NavLink key={n.to} to={n.to} className={({ isActive }) => (isActive ? 'active' : '')} onClick={() => setMore(false)}>
                  <Icon name={n.icon} size={22} /><span>{n.label}</span><Count of={n.badge} />
                </NavLink>
              ))}
            </div>
            <div className="sheet-actions">
              <ThemeToggle withLabel />
              <button className="btn ghost" onClick={() => sb().auth.signOut()}><Icon name="logout" size={16} />Log out</button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function Count({ of }: { of?: 'alerts' | 'cases' }) {
  const ws = useWorkspace(), n = of === 'alerts' ? ws.incidents.length : of === 'cases' ? ws.openCases : 0;
  return n ? <span className={`count ${of === 'alerts' && ws.incidents.some(i => i.severity === 'critical') ? '' : 'warn'}`}>{n > 99 ? '99+' : n}</span> : null;
}

/** Search across the workspace's own devices, rooms and buildings (already loaded, RLS-scoped). */
function GlobalSearch({ onDone }: { onDone?: () => void }) {
  const ws = useWorkspace();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [idx, setIdx] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); input.current?.focus(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const results = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t) return [];
    const hit = (s: string | null | undefined) => (s ?? '').toLowerCase().includes(t);
    return [
      ...ws.devices.filter(d => hit(d.name) || hit(d.topic_base)).map(d => ({ key: d.id, kind: 'Device', label: d.name, sub: ws.rooms.find(r => r.id === d.room_id)?.name ?? 'No room', to: `/devices/${d.id}`, icon: 'device' })),
      ...ws.rooms.filter(r => hit(r.name)).map(r => ({ key: r.id, kind: 'Room', label: r.name, sub: ws.sites.find(s => s.id === r.site_id)?.name ?? '', to: `/rooms/${r.id}`, icon: 'cube' })),
      ...ws.sites.filter(s => hit(s.name)).map(s => ({ key: s.id, kind: 'Building', label: s.name, sub: `${ws.rooms.filter(r => r.site_id === s.id).length} rooms`, to: '/infrastructure', icon: 'building' }))
    ].slice(0, 8);
  }, [q, ws.devices, ws.rooms, ws.sites]);
  const go = (to: string) => { nav(to); setQ(''); setOpen(false); input.current?.blur(); onDone?.(); };
  return (
    <div className="search">
      <Icon name="search" size={16} />
      <input ref={input} value={q} placeholder="Search devices, rooms, or buildings…" aria-label="Search"
        onChange={e => { setQ(e.target.value); setOpen(true); setIdx(0); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={e => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setIdx(i => Math.min(i + 1, results.length - 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setIdx(i => Math.max(i - 1, 0)); }
          if (e.key === 'Enter' && results[idx]) go(results[idx].to);
          if (e.key === 'Escape') { setQ(''); input.current?.blur(); }
        }} />
      <kbd className="hide-mobile">Ctrl + K</kbd>
      {open && q.trim() && (
        <div className="search-results" role="listbox">
          {results.length === 0 ? <div className="faint small" style={{ padding: 12 }}>No matches</div> : results.map((r, i) => (
            <button key={r.kind + r.key} role="option" aria-selected={i === idx} className={i === idx ? 'active' : ''} onMouseDown={() => go(r.to)}>
              <Icon name={r.icon} size={15} /><span className="ellipsis" style={{ flex: 1 }}>{r.label}<span className="faint small"> · {r.sub}</span></span><span className="faint small">{r.kind}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ThemeToggle({ withLabel = false }: { withLabel?: boolean }) {
  const ws = useWorkspace();
  const prefs = ws.profile?.preferences, set = prefs?.theme ?? 'dark';
  const theme = set === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : set, next = theme === 'dark' ? 'light' : 'dark';
  return (
    <button className={withLabel ? 'btn ghost' : 'btn ghost icon round theme-toggle'} title={`Switch to ${next} theme`} aria-label={`Switch to ${next} theme`} onClick={() => { applyLook({ palette: prefs?.palette, accent: prefs?.accent, theme: next }); void ws.savePrefs({ theme: next }); }}><Icon name={theme === 'dark' ? 'sun' : 'moon'} size={18} />{withLabel && (next === 'light' ? 'Light theme' : 'Dark theme')}</button>
  );
}

export function SystemStatus() {
  const ws = useWorkspace();
  const crit = ws.incidents.filter(i => i.severity === 'critical').length;
  const warn = ws.incidents.length - crit;
  const offline = ws.devices.filter(d => deviceStatus(d) === 'offline' && d.connection !== 'never_connected').length;
  const [cls, label] = crit ? ['critical', `${crit} critical`] : warn ? ['warning', `${warn} warning${warn > 1 ? 's' : ''}`]
    : offline ? ['warning', `${offline} offline`] : ws.devices.length ? ['normal', 'All Systems Online'] : ['offline', 'No devices yet'];
  return <NavLink to="/incidents" className={`status-pill ${cls}`}><span className={`dot ${cls}`} />{label}</NavLink>;
}

export function TopBar({ crumbs, children }: { crumbs: ReactNode[]; children?: ReactNode }) {
  const ws = useWorkspace();
  const nav = useNavigate();
  const loc = useLocation();
  // Back always goes one level up (the first crumb's link), never out of the app through browser history.
  const first = crumbs[0] as { props?: { to?: string } } | undefined;
  const parent = crumbs.length > 1 ? (first?.props?.to ?? '/') : null;
  const [searching, setSearching] = useState(false);
  const title = crumbs[crumbs.length - 1];
  return (
    <header className={`topbar ${searching ? 'searching' : ''}`}>
      {parent && <button className="btn ghost icon round show-mobile m-back" aria-label="Back" onClick={() => nav(parent)}><Icon name="back" size={20} /></button>}
      <h1 className="m-title show-mobile ellipsis">{title}</h1>
      <div className="crumbs">
        {crumbs.map((c, i) => <span key={i} className="row">{i > 0 && <Icon name="chevron" size={12} />}{i === crumbs.length - 1 ? <strong>{c}</strong> : c}</span>)}
      </div>
      <GlobalSearch onDone={() => setSearching(false)} />
      <div className="spacer" />
      {!loc.pathname.startsWith('/assistant') && <NavLink to="/assistant" className="btn ghost icon round show-mobile m-ai" aria-label="AI assistant"><Icon name="spark" size={19} /></NavLink>}
      <button className="btn ghost icon round show-mobile m-search" aria-label={searching ? 'Close search' : 'Search'} onClick={() => setSearching(v => !v)}><Icon name={searching ? 'close' : 'search'} size={19} /></button>
      {children}
      <span className="hide-mobile"><SystemStatus /></span>
      <HelpButton />
      <NavLink to="/incidents" className="btn ghost icon round bell" aria-label={`${ws.incidents.length} open incidents`}>
        <Icon name="bell" size={18} />{ws.incidents.length > 0 && <span className="bell-count">{ws.incidents.length}</span>}
      </NavLink>
      <span className="hide-mobile"><ThemeToggle /></span>
    </header>
  );
}
