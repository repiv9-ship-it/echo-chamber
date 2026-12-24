import { useEffect, useState } from 'react';
import { ok, sb, publicConfig } from '../lib/supabase';
import { useAsync, useAuth, useWorkspace } from '../lib/workspace';
import type { Activity, Prefs } from '../lib/types';
import { dateTime, timeAgo } from '../lib/format';
import { TopBar } from '../components/Shell';
import { Icon } from '../components/icons';
import { CopyButton, Empty, ErrorBox, Loading, Panel, toast, toastError } from '../components/ui';
import { Appearance } from '../components/Appearance';
import { useActorName } from '../lib/security';
import { useTour } from '../components/Tour';
import { currentSubscription, disablePush, enablePush, pushBlocker, testPush } from '../lib/push';

export default function Settings() {
  return (
    <>
      <TopBar crumbs={['Settings']} />
      <div className="page">
        <div className="page-head"><div><h1>Settings</h1><p>Your profile, workspace, integrations and security.</p></div></div>
        <div className="grid cols-2">
          <div className="stack" style={{ gap: 16 }}>
            <Appearance />
            <PreferencesPanel />
            <PhoneAlertsPanel />
          </div>
          <div className="stack" style={{ gap: 16 }}>
            <ProfilePanel />
            <WorkspacePanel />
            <SecurityPanel />
            <IntegrationsPanel />
          </div>
        </div>
        <div style={{ marginTop: 16 }}><ActivityPanel /></div>
      </div>
    </>
  );
}

function ProfilePanel() {
  const ws = useWorkspace();
  const { session } = useAuth();
  const [name, setName] = useState(ws.profile?.full_name ?? '');
  const [busy, setBusy] = useState(false);
  useEffect(() => setName(ws.profile?.full_name ?? ''), [ws.profile?.full_name]);
  const save = async () => {
    setBusy(true);
    try {
      ok(await sb().from('profiles').update({ full_name: name.trim().slice(0, 120) || null }).eq('id', session!.user.id));
      await ws.reload(['profile']);
      toast('Profile saved', 'success');
    } catch (e) { toastError(e); } finally { setBusy(false); }
  };
  return (
    <Panel title="Profile">
      <div className="stack">
        <label className="field"><span>Email</span><input className="input" value={session?.user.email ?? ''} disabled /></label>
        <label className="field"><span>Display name</span><input className="input" maxLength={120} value={name} onChange={e => setName(e.target.value)} /></label>
        <div><button className="btn primary" disabled={busy || name === (ws.profile?.full_name ?? '')} onClick={save}>{busy ? 'Saving…' : 'Save'}</button></div>
      </div>
    </Panel>
  );
}

function PreferencesPanel() {
  const ws = useWorkspace(), tour = useTour();
  const prefs: Prefs = ws.profile?.preferences ?? {};
  const [perm, setPerm] = useState(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);
  const update = (patch: Partial<Prefs>) => void ws.savePrefs(patch);
  return (
    <Panel title="Notifications and 3D" actions={<button className="btn sm" onClick={() => tour.start(0)}><Icon name="help" size={14} />Restart the guided tour</button>}>
      <div className="stack">
        <label className="check"><input type="checkbox" checked={prefs.lowPower3d === true} onChange={e => update({ lowPower3d: e.target.checked })} />Low-power 3D (no shadows or antialiasing; recommended on laptops and phones)</label>
        <div className="divider" style={{ margin: '4px 0' }} />
        <label className="check"><input type="checkbox" checked={prefs.notifyCritical !== false} onChange={e => update({ notifyCritical: e.target.checked })} />Notify me about critical incidents</label>
        <label className="check"><input type="checkbox" checked={prefs.notifySound !== false} onChange={e => update({ notifySound: e.target.checked })} />Play a short sound with critical alerts</label>
        <label className="check"><input type="checkbox" checked={prefs.notifyWarning === true} onChange={e => update({ notifyWarning: e.target.checked })} />Notify me about warnings</label>
        <div className="row between">
          <span className="muted">Browser notifications (when this tab is in the background): {perm === 'granted' ? 'allowed' : perm === 'denied' ? 'blocked in browser settings' : perm === 'unsupported' ? 'not supported' : 'not enabled'}</span>
          {perm === 'default' && <button className="btn sm" onClick={async () => setPerm(await Notification.requestPermission())}>Enable</button>}
        </div>
        <p className="muted" style={{ margin: 0, fontSize: 12 }}>In-app notifications only work while Echo Chamber is open. Email or SMS delivery is not configured.</p>
      </div>
    </Panel>
  );
}

function PhoneAlertsPanel() {
  const blocker = pushBlocker();
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => { void currentSubscription().then(s => setOn(Boolean(s))); }, []);
  const run = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(what);
    try { await fn(); } catch (e) { toastError(e); } finally { setBusy(null); }
  };
  return (
    <Panel title={<span className="row"><Icon name="phone" size={16} />Phone alerts</span>}>
      <div className="stack">
        <p className="muted" style={{ margin: 0 }}>Critical alerts are pushed to this phone or browser even when Echo Chamber is closed. The notification stays on screen
          and vibrates until you open or dismiss it, and says who was last in the room (by badge).</p>
        {blocker ? <div className="notice warn"><Icon name="alert" />{blocker}</div> : (
          <div className="row between wrap">
            <span className={`badge ${on ? 'online' : 'outline'}`}>{on === null ? 'Checking…' : on ? 'On for this device' : 'Off for this device'}</span>
            <div className="btn-row">
              {on ? (
                <>
                  <button className="btn sm" disabled={!!busy} onClick={() => run('test', async () => { const r = await testPush(); toast(`Test alert sent to ${r.sent} device${r.sent > 1 ? 's' : ''}`, 'success'); })}>{busy === 'test' && <span className="spinner" />}Send test alert</button>
                  <button className="btn sm ghost" disabled={!!busy} onClick={() => run('off', async () => { await disablePush(); setOn(false); toast('Phone alerts turned off for this device'); })}>Turn off</button>
                </>
              ) : (
                <button className="btn sm primary" disabled={!!busy} onClick={() => run('on', async () => { await enablePush(); setOn(true); toast('Phone alerts are on. Send a test to check.', 'success'); })}>{busy === 'on' && <span className="spinner" />}Turn on phone alerts</button>
              )}
            </div>
          </div>
        )}
        <p className="faint small" style={{ margin: 0 }}>Uses the phone's own notification system: Do Not Disturb and Focus modes can still silence it. On iPhone (iOS 16.4+) it only works from the Home Screen app.</p>
      </div>
    </Panel>
  );
}

function SecurityPanel() {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const change = async () => {
    if (pw.length < 8) return toast('Use at least 8 characters.', 'error');
    if (pw !== pw2) return toast('The passwords do not match.', 'error');
    setBusy(true);
    try {
      const { error } = await sb().auth.updateUser({ password: pw });
      if (error) throw new Error(error.message);
      setPw(''); setPw2('');
      toast('Password changed', 'success');
    } catch (e) { toastError(e); } finally { setBusy(false); }
  };
  return (
    <Panel title="Security">
      <div className="stack">
        <div className="form-grid">
          <label className="field"><span>New password</span><input className="input" type="password" autoComplete="new-password" value={pw} onChange={e => setPw(e.target.value)} /></label>
          <label className="field"><span>Confirm</span><input className="input" type="password" autoComplete="new-password" value={pw2} onChange={e => setPw2(e.target.value)} /></label>
        </div>
        <div className="btn-row">
          <button className="btn primary" disabled={busy || !pw} onClick={change}>{busy ? 'Saving…' : 'Change password'}</button>
          <button className="btn" onClick={() => sb().auth.signOut()}><Icon name="logout" size={14} />Sign out</button>
          <button className="btn" onClick={() => sb().auth.signOut({ scope: 'global' })}>Sign out everywhere</button>
        </div>
      </div>
    </Panel>
  );
}

function WorkspacePanel() {
  const ws = useWorkspace();
  const { session } = useAuth();
  const [name, setName] = useState(ws.org?.name ?? '');
  const [busy, setBusy] = useState(false);
  useEffect(() => setName(ws.org?.name ?? ''), [ws.org?.name]);
  const members = useAsync(async () => ok(await sb().from('organization_members').select('user_id, role, created_at').eq('org_id', ws.org!.id).order('created_at')) as { user_id: string; role: string; created_at: string }[], [ws.org?.id]);
  const save = async () => {
    const n = name.trim();
    if (n.length < 2) return toast('The name is too short.', 'error');
    setBusy(true);
    try {
      const row = ok(await sb().from('organizations').update({ name: n.slice(0, 80) }).eq('id', ws.org!.id).select('id').maybeSingle());
      if (!row) throw new Error('Only owners and admins can rename the workspace.');
      await ws.reload(['orgs']);
      toast('Workspace renamed', 'success');
    } catch (e) { toastError(e); } finally { setBusy(false); }
  };
  return (
    <Panel title="Workspace" sub={`your role: ${ws.role}`}>
      <div className="stack">
        <label className="field"><span>Name</span><input className="input" maxLength={80} value={name} disabled={!ws.canEdit} onChange={e => setName(e.target.value)} /></label>
        <label className="field"><span>MQTT namespace</span>
          <div className="row"><span className="topic">echo/{ws.org?.slug}/…</span><CopyButton text={`echo/${ws.org?.slug}/`} /></div>
          <small>Fixed when the workspace is created, because every device topic starts with it. It contains no personal information.</small>
        </label>
        {ws.canEdit && <div><button className="btn primary" disabled={busy || name.trim() === ws.org?.name} onClick={save}>{busy ? 'Saving…' : 'Save'}</button></div>}
        <div className="divider" style={{ margin: '4px 0' }} />
        <div style={{ fontWeight: 500 }}>Members</div>
        {members.loading ? <Loading /> : members.error ? <ErrorBox error={members.error} retry={members.reload} /> : (
          <ul className="list" style={{ margin: '0 -16px' }}>{members.data!.map(m => (
            <li key={m.user_id}><Icon name="user" size={14} /><div style={{ flex: 1 }}>{m.user_id === session?.user.id ? 'You' : `Member ${m.user_id.slice(0, 8)}`}<div className="muted">joined {timeAgo(m.created_at)}</div></div><span className="badge">{m.role}</span></li>
          ))}</ul>
        )}
        <p className="muted" style={{ margin: 0, fontSize: 12 }}>Member invitations are not implemented yet. Each account currently manages its own workspace.</p>
      </div>
    </Panel>
  );
}

function IntegrationsPanel() {
  const cfg = publicConfig;
  return (
    <Panel title="Integrations">
      <dl className="kv">
        <dt>MQTT broker</dt><dd><span className="topic">{cfg?.mqtt.host ?? '—'}</span>{cfg?.mqtt.signed && <> <span className="badge warning">Shared public broker</span></>}</dd>
        {cfg?.mqtt.signed
          ? <><dt>Port</dt><dd>{cfg.mqtt.port} ({cfg.mqtt.tls ? 'TLS' : 'plaintext'})</dd></>
          : <><dt>Ports</dt><dd>{[cfg?.mqtt.tls ? `${cfg.mqtt.tlsPort} (TLS)` : null, cfg?.mqtt.plaintext ? `${cfg.mqtt.port} (plaintext)` : null].filter(Boolean).join(', ') || 'none enabled'}</dd></>}
        <dt>Transport</dt><dd>{cfg?.mqtt.tls ? <span className="badge normal">TLS</span> : <span className="badge warning">No TLS: local development only</span>}</dd>
        <dt>Device auth</dt><dd>{cfg?.mqtt.signed
          ? 'Every message is signed with the device\'s own key (HMAC-SHA256, timestamped). Unsigned, forged, old or replayed messages are rejected. Anyone who knows a topic can still read the data on a public broker.'
          : 'Per-device username and secret; each device may only publish under its own topic.'}</dd>
        <dt>AI assistant</dt><dd>{cfg?.ai.configured ? <><span className="badge normal">Configured</span> <span className="muted">{cfg.ai.model}</span></> : <span className="badge offline">Not configured (GROQ_API_KEY)</span>}</dd>
      </dl>
    </Panel>
  );
}

function ActivityPanel() {
  const ws = useWorkspace();
  const actor = useActorName();
  const [shown, setShown] = useState<Record<string, number>>({});
  const res = useAsync(async () => ok(await sb().from('activity_log').select('*').eq('org_id', ws.org!.id).order('created_at', { ascending: false }).limit(100)) as Activity[], [ws.org?.id]);
  return (
    <Panel title="Activity log" sub="last 100 changes" actions={<button className="btn sm" onClick={res.reload}><Icon name="refresh" size={14} /></button>} flush>
      {res.loading ? <Loading /> : res.error ? <ErrorBox error={res.error} retry={res.reload} /> : !res.data?.length ? <Empty title="No activity yet" /> : (
        <div className="act-days">{groupByDay(res.data).map((g, gi) => (
          <details key={g.day} className="act-day" open={gi === 0}>
            <summary><Icon name="chevron" size={14} className="act-chev" /><strong>{g.label}</strong><span className="faint small">{g.items.length} change{g.items.length === 1 ? '' : 's'}</span>
              <span className="act-kinds">{[...new Set(g.items.map(a => a.action.split('_')[0]))].slice(0, 4).map(k => <span key={k} className="chip">{k}</span>)}</span></summary>
            <ul className="act-list">{g.items.slice(0, shown[g.day] ?? 8).map(a => {
              const who = actor(a.actor_id);
              const detail = summarise(a.details);
              return (
                <li key={a.id}>
                  <details className="act-item">
                    <summary>
                      <span className="act-time" title={dateTime(a.created_at)}>{new Date(a.created_at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span>
                      <span className="act-what"><strong>{a.action.replace(/_/g, ' ')}</strong>{a.entity_type && <span className="faint small"> · {a.entity_type}</span>}</span>
                      <span className="faint small">{who}</span>
                      {detail && <Icon name="chevron" size={12} className="act-chev" />}
                    </summary>
                    {detail && <div className="act-detail">{detail}</div>}
                  </details>
                </li>
              );
            })}
              {g.items.length > (shown[g.day] ?? 8) && <li><button className="btn ghost sm act-more" onClick={() => setShown(x => ({ ...x, [g.day]: (x[g.day] ?? 8) + 20 }))}>Show {Math.min(20, g.items.length - (shown[g.day] ?? 8))} more of {g.items.length - (shown[g.day] ?? 8)}</button></li>}
            </ul>
          </details>
        ))}</div>
      )}
    </Panel>
  );
}

function groupByDay(items: Activity[]) {
  const out: { day: string; label: string; items: Activity[] }[] = [];
  const today = new Date().toDateString(), yesterday = new Date(Date.now() - 86_400_000).toDateString();
  for (const a of items) {
    const d = new Date(a.created_at), day = d.toDateString();
    let g = out.find(x => x.day === day);
    if (!g) out.push(g = { day, label: day === today ? 'Today' : day === yesterday ? 'Yesterday' : d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }), items: [] });
    g.items.push(a);
  }
  return out;
}

function summarise(details: unknown): string {
  if (!details || typeof details !== 'object') return '';
  return Object.entries(details as Record<string, unknown>).filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`).join(' · ').slice(0, 300);
}
