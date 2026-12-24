import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { NEXT, STATUS_LABEL, useActorName, useCases, type CaseNote, type CasePerson, type CaseStatus, type SecurityCase } from '../lib/security';
import { ok, sb } from '../lib/supabase';
import { useAsync, useNow, useWorkspace } from '../lib/workspace';
import { dateTime, localTimes, timeAgo } from '../lib/format';
import { Icon } from './icons';
import { UpdateNeeded } from './RoomPermissions';
import { Empty, ErrorBox, Loading, Modal, toastError } from './ui';

const KIND: Record<string, [string, string]> = { failure_after_access: ['door', 'A device stopped after someone was near it'], config_before_failure: ['settings', 'A device stopped after a change'], unauthorized_access: ['shield', 'Someone tried a restricted room'], unknown_badges: ['badge', 'Unknown badges'], multiple_devices_lost: ['device', 'Several devices stopped together'] };
const TONE: Record<CaseStatus, string> = { new: 'critical', investigating: 'warning', confirmed: 'critical', dismissed: 'offline', resolved: 'normal' };
const open = (c: SecurityCase) => c.status === 'new' || c.status === 'investigating';
const ACTION: Record<string, string> = { status_new: 'set it to new', status_investigating: 'started looking into it', status_confirmed: 'confirmed it', status_dismissed: 'dismissed it', status_resolved: 'resolved it', note: 'wrote a note', happened_again: 'It happened again', person_cleared: 'cleared a person', person_confirmed: 'confirmed a person was involved', person_possible: 'put a person back to possible' };

export function Cases() {
  const ws = useWorkspace(), q = useCases(), now = useNow(30_000), [params, setParams] = useSearchParams(), [show, setShow] = useState<CaseStatus | 'open' | 'all'>('open');
  if (!ws.canEdit) return <Empty title="Only for owners and admins">Investigations name people, so only the owners and admins of the workspace can see them.</Empty>;
  if (q.error) return <ErrorBox error={q.error} retry={q.reload} />;
  if (!q.data) return <Loading />;
  if (q.data.missing) return <UpdateNeeded />;
  const all = q.data.cases, list = all.filter(c => show === 'all' || (show === 'open' ? open(c) : c.status === show)), id = params.get('case'), current = all.find(c => c.id === id);
  const go = (c: string | null) => { const p = new URLSearchParams(params); if (c) p.set('case', c); else p.delete('case'); setParams(p, { replace: true }); };
  const n = (s: typeof show) => all.filter(c => s === 'all' || (s === 'open' ? open(c) : c.status === s)).length;
  return <>
    <div className="chips-scroll" role="group" aria-label="Status" style={{ marginBottom: 12 }}>{(['open', 'new', 'investigating', 'confirmed', 'dismissed', 'resolved', 'all'] as const).map(s => <button key={s} aria-pressed={show === s} className={show === s ? 'on' : ''} onClick={() => setShow(s)}>{s === 'open' ? 'To review' : s === 'all' ? 'All' : STATUS_LABEL[s]} <b>{n(s)}</b></button>)}</div>
    {!list.length ? <section className="panel"><Empty title={show === 'open' ? 'Nothing to review' : 'No investigations here'}>Echo Chamber opens one when a device stops shortly after someone was near it or changed it, when a badge is refused at a restricted room, or when unknown badges are tried again and again.</Empty></section>
      : <ul className="cases">{list.map(c => <li key={c.id}><button className="panel case" onClick={() => go(c.id)}>
        <span className={`case-ico ${c.severity}`}><Icon name={KIND[c.kind]?.[0] ?? 'shield'} size={18} /></span>
        <span className="case-main"><strong>{c.title}</strong><span className="faint small">{[ws.rooms.find(r => r.id === c.room_id)?.name, timeAgo(c.occurred_at, now)].filter(Boolean).join(' · ')}</span>
          {c.security_case_people.length > 0 && <span className="small muted">Possibly related: {c.security_case_people.filter(p => p.review !== 'cleared').map(p => p.name).join(', ') || 'everyone was cleared'}</span>}</span>
        <span className={`badge ${TONE[c.status]}`}>{STATUS_LABEL[c.status]}</span><Icon name="chevron" size={15} /></button></li>)}</ul>}
    {current && <CaseView key={current.id} c={current} all={all} onClose={() => go(null)} changed={() => { q.reload(); }} />}
  </>;
}

function CaseView({ c, all, onClose, changed }: { c: SecurityCase; all: SecurityCase[]; onClose: () => void; changed: () => void }) {
  const ws = useWorkspace(), actor = useActorName(), [busy, setBusy] = useState(false), [note, setNote] = useState(''), [ask, setAsk] = useState<{ status?: CaseStatus; person?: CasePerson } | null>(null), [why, setWhy] = useState('');
  const history = useAsync(async () => ok(await sb().from('security_case_log').select('id, actor_id, action, note, created_at').eq('case_id', c.id).order('created_at', { ascending: false }).limit(200)) as CaseNote[], [c.id]);
  const run = async (what: () => Promise<unknown>) => { setBusy(true); try { await what(); setAsk(null); setWhy(''); setNote(''); history.reload(); changed(); } catch (e) { toastError(e); } finally { setBusy(false); } };
  const to = (status: CaseStatus) => (status === 'investigating' ? void run(() => api(`/api/security/cases/${c.id}`, { method: 'PATCH', body: { status } })) : setAsk({ status }));
  const review = (p: CasePerson, r: CasePerson['review']) => (r === 'confirmed' ? setAsk({ person: p }) : void run(() => api(`/api/security/people/${p.id}`, { method: 'PATCH', body: { review: r } })));
  const others = (p: CasePerson) => all.filter(x => x.id !== c.id && x.security_case_people.some(y => y.subject_type === p.subject_type && y.subject_id === p.subject_id && y.review !== 'cleared')).length;
  const device = ws.devices.find(d => d.id === c.device_id), room = ws.rooms.find(r => r.id === c.room_id), first = localTimes(c.report.split('\n')[0]), causes = c.report.trim().split('\n').at(-1);
  return (
    <Modal drawer title="Investigation" onClose={onClose}>
      <div className="stack case-view" style={{ gap: 18 }}>
        <div><span className={`badge ${TONE[c.status]}`}>{STATUS_LABEL[c.status]}</span><h2>{c.title}</h2><p className="muted">{first}</p>
          <dl className="kv"><dt>When</dt><dd>{dateTime(c.occurred_at)}</dd><dt>What</dt><dd>{KIND[c.kind]?.[1] ?? c.kind}</dd>{room && <><dt>Room</dt><dd><Link to={`/rooms/${room.id}`}>{room.name}</Link></dd></>}{device && <><dt>Device</dt><dd><Link to={`/devices/${device.id}`}>{device.name}</Link></dd></>}</dl></div>
        <section><h3>What was recorded</h3><ol className="evidence">{c.evidence.map((e, i) => <li key={i}><time>{new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time><span>{e.text}</span></li>)}</ol><p className="faint small">Kept as it was recorded. Nobody can change it.</p></section>
        <section><h3>Possibly related</h3>
          <div className="notice small"><Icon name="alert" /><span>These people were near in time or place. That does not show that anyone caused it. {causes}</span></div>
          {!c.security_case_people.length ? <p className="muted">Nobody could be linked to this.</p> : <ul className="suspects">{c.security_case_people.map(p => { const o = others(p); return <li key={p.id}>
            <div className="row between"><strong>{p.name}</strong><span className={`badge ${p.review === 'cleared' ? 'normal' : p.review === 'confirmed' ? 'critical' : 'outline'}`}>{p.review === 'cleared' ? 'Cleared' : p.review === 'confirmed' ? 'Involved' : `${p.relevance === 'high' ? 'Close' : p.relevance === 'medium' ? 'Some' : 'Weak'} link`}</span></div>
            <ul className="plain">{p.reasons.map(r => <li key={r}>{r}</li>)}{o > 0 && <li>Also near in {o} other investigation{o > 1 ? 's' : ''}</li>}</ul>
            {open(c) && <div className="btn-row">{p.review !== 'cleared' && <button className="btn sm" disabled={busy} onClick={() => review(p, 'cleared')}>Not involved</button>}{p.review !== 'confirmed' && <button className="btn sm" disabled={busy} onClick={() => review(p, 'confirmed')}>Was involved…</button>}{p.review !== 'possible' && <button className="btn ghost sm" disabled={busy} onClick={() => review(p, 'possible')}>Undo</button>}</div>}
          </li>; })}</ul>}</section>
        <section><h3>Your decision</h3><div className="btn-row">{NEXT[c.status].map(s => <button key={s} className={`btn ${s === 'investigating' ? 'primary' : ''}`} disabled={busy} onClick={() => to(s)}>{s === 'investigating' ? (c.status === 'new' ? 'Look into it' : 'Open it again') : s === 'confirmed' ? 'Confirm…' : s === 'dismissed' ? 'Dismiss…' : 'Resolve…'}</button>)}</div></section>
        <section><h3>History</h3>
          <form className="note-form" onSubmit={e => { e.preventDefault(); void run(() => api(`/api/security/cases/${c.id}/notes`, { body: { note } })); }}><input className="input" value={note} maxLength={2000} placeholder="Add a note" aria-label="Note" onChange={e => setNote(e.target.value)} /><button className="btn" disabled={busy || !note.trim()}>Add</button></form>
          {history.error ? <ErrorBox error={history.error} retry={history.reload} /> : <ol className="evidence">{history.data?.map(h => <li key={h.id}><time>{dateTime(h.created_at)}</time><span>{h.actor_id ? `${actor(h.actor_id)} ` : ''}{ACTION[h.action] ?? h.action}{h.note ? `: ${h.note}` : ''}</span></li>)}<li><time>{dateTime(c.created_at)}</time><span>Opened by the platform</span></li></ol>}</section>
      </div>
      {ask && <Modal title={ask.person ? `${ask.person.name} was involved` : ask.status === 'confirmed' ? 'Confirm this investigation' : ask.status === 'dismissed' ? 'Dismiss this investigation' : 'Resolve this investigation'} onClose={() => setAsk(null)} footer={<><button className="btn" onClick={() => setAsk(null)}>Cancel</button><button className="btn primary" disabled={busy || !why.trim()} onClick={() => run(() => (ask.person ? api(`/api/security/people/${ask.person.id}`, { method: 'PATCH', body: { review: 'confirmed', note: why } }) : api(`/api/security/cases/${c.id}`, { method: 'PATCH', body: { status: ask.status, note: why } })))}>Save</button></>}>
        <label className="field"><span>{ask.person ? 'What shows that this person was involved?' : ask.status === 'dismissed' ? 'Why is it not a problem?' : ask.status === 'resolved' ? 'What was done?' : 'What did you find?'}</span><textarea className="input" rows={4} maxLength={2000} value={why} onChange={e => setWhy(e.target.value)} /><small>Saved in the history with your name.</small></label></Modal>}
    </Modal>
  );
}
