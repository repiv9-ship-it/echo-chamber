import { useMemo, useState } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { normalizeUid, presenceAt, type Person } from '@echo/shared';
import { TopBar } from '../components/Shell';
import { Icon } from '../components/icons';
import { Confirm, Empty, ErrorBox, Panel, toast, toastError } from '../components/ui';
import { fmtTime, useBadgeLog, usePeople, type BadgeEntry } from '../lib/access-log';
import { ok, sb } from '../lib/supabase';
import { api } from '../lib/api';
import { useWorkspace } from '../lib/workspace';
import { Cases } from '../components/Cases';
import { RoomPermissions } from '../components/RoomPermissions';
import { Timeline } from '../components/Timeline';

type Tab = 'activity' | 'rooms' | 'cases' | 'people';
/** Who entered, who may enter, what looks unusual, and whose badge is whose. */
export function AccessPage() {
  const ws = useWorkspace(), people = usePeople(), log = useBadgeLog({ sinceMs: 30 * 24 * 3600_000 });
  const [params, setParams] = useSearchParams(), [prefillUid, setPrefillUid] = useState<string | null>(null);
  const tabs: [Tab, string, number?][] = [['activity', 'Activity'], ...(ws.canEdit ? [['rooms', 'Room permissions'], ['cases', 'Investigations', ws.openCases]] as [Tab, string, number?][] : []), ['people', 'People', people.length]];
  const tab = tabs.find(t => t[0] === params.get('tab'))?.[0] ?? 'activity', go = (t: Tab) => setParams(t === 'activity' ? {} : { tab: t }, { replace: true });
  return (
    <>
      <TopBar crumbs={['Access & security']} />
      <div className="page">
        <div className="page-head"><div><h1>Access and security</h1><p>Who entered which room, who may, and what looks unusual.</p></div></div>
        <div className="tabs" role="tablist" data-tour="access-tabs">{tabs.map(([k, l, n]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'active' : ''} onClick={() => go(k)}>{l}{n ? <b className={`tab-n ${k === 'cases' ? 'warn' : ''}`}>{n}</b> : null}</button>)}</div>
        {tab === 'activity' && <>
          {log.error && <ErrorBox error={log.error} retry={log.reload} />}
          <Presence entries={log.data ?? []} />
          <Timeline start={{ roomId: params.get('room') ?? '' }} onRegister={uid => { setPrefillUid(uid); go('people'); }} />
        </>}
        {tab === 'rooms' && <RoomPermissions />}
        {tab === 'cases' && <Cases />}
        {tab === 'people' && <PeopleView people={people} entries={log.data ?? []} prefillUid={prefillUid} canEdit={ws.canEdit} />}
      </div>
    </>
  );
}

/** Who is inside now, by badge. */
function Presence({ entries }: { entries: BadgeEntry[] }) {
  const ws = useWorkspace(), inside = useMemo(() => ws.rooms.map(r => ({ room: r, ...presenceAt(entries, r.id) })), [entries, ws.rooms]);
  return (
    <div className="presence-grid">
      {inside.map(({ room, inside: ppl, lastEntry }) => (
        <Link key={room.id} to={`/rooms/${room.id}`} className={`presence-card ${ppl.length ? 'occupied' : ''}`}>
          <div className="row between"><strong className="ellipsis">{room.name}</strong><span className={`badge ${ppl.length ? 'online' : 'outline'}`}>{ppl.length ? `${ppl.length} inside` : 'Empty'}</span></div>
          <div className="small muted ellipsis">{ppl.length ? ppl.map(p => p.person).join(', ') : lastEntry ? `Last in: ${lastEntry.person}, ${fmtTime(lastEntry.at)}` : 'No badge scans yet'}{room.access_mode === 'restricted' && ' · restricted'}</div>
        </Link>
      ))}
    </div>
  );
}

function PeopleView({ people, entries, prefillUid, canEdit }: { people: Person[]; entries: BadgeEntry[]; prefillUid: string | null; canEdit: boolean }) {
  const ws = useWorkspace();
  const [form, setForm] = useState<{ id?: string; name: string; uid: string; role: string } | null>(prefillUid ? { name: '', uid: prefillUid, role: '' } : null);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<Person | null>(null);
  const lastUnknown = entries.find(e => e.direction === 'unknown' && !people.some(p => p.uid === e.uid));
  const lastSeen = (uid: string) => entries.find(e => e.uid === uid);

  async function save(next: Person[]) {
    if (!ws.org) return;
    setBusy(true);
    try {
      // RLS: only owners/admins can update the workspace row.
      ok(await sb().from('organizations').update({ settings: { ...(ws.org.settings ?? {}), people: next } }).eq('id', ws.org.id).select('id').single());
      await api(`/api/orgs/${ws.org.id}/people/refresh`, { method: 'POST' }).catch(() => {});
      await ws.reload(['orgs']);
      setForm(null);
      toast('People saved', 'success');
    } catch (e) { toastError(e); } finally { setBusy(false); }
  }

  function submit() {
    if (!form) return;
    const uid = normalizeUid(form.uid);
    if (!form.name.trim()) return toast('Enter a name', 'error');
    if (!uid) return toast('The badge UID must be hexadecimal, like 04A1B2C3', 'error');
    const clash = people.find(p => p.uid === uid && p.id !== form.id);
    if (clash) return toast(`Badge ${uid} already belongs to ${clash.name}`, 'error');
    const person: Person = { id: form.id ?? crypto.randomUUID(), name: form.name.trim(), uid, ...(form.role.trim() ? { role: form.role.trim() } : {}) };
    void save(form.id ? people.map(p => (p.id === form.id ? person : p)) : [...people, person]);
  }

  return (
    <Panel title="People and badges" sub="A scan of a badge that is not listed is logged as Unknown badge" flush
      actions={canEdit && !form ? <button className="btn sm primary" onClick={() => setForm({ name: '', uid: '', role: '' })}><Icon name="plus" size={14} />Add person</button> : undefined}>
      {form && (
        <div className="panel-body person-form">
          <div className="form-grid">
            <label className="field"><span>Name</span><input className="input" autoFocus value={form.name} maxLength={80} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
            <label className="field"><span>Badge UID</span><input className="input mono" value={form.uid} placeholder="04A1B2C3" onChange={e => setForm({ ...form, uid: e.target.value })} /></label>
            <label className="field"><span>Role <small>(optional)</small></span><input className="input" value={form.role} maxLength={60} placeholder="Technician" onChange={e => setForm({ ...form, role: e.target.value })} /></label>
          </div>
          {lastUnknown && !form.uid && <button className="btn sm ghost" onClick={() => setForm({ ...form, uid: lastUnknown.uid })}><Icon name="badge" size={14} />Use the last unknown badge {lastUnknown.uid} ({fmtTime(lastUnknown.at)})</button>}
          <div className="btn-row" style={{ marginTop: 12 }}>
            <button className="btn primary" disabled={busy} onClick={submit}>{busy && <span className="spinner" />}{form.id ? 'Save' : 'Add person'}</button>
            <button className="btn" onClick={() => setForm(null)}>Cancel</button>
          </div>
        </div>
      )}
      {people.length === 0 && !form ? (
        <Empty title="No people yet">Add each person with their badge UID. Tip: scan an unregistered badge, then use Register in the activity list.</Empty>
      ) : (
        <ul className="list">
          {people.map(p => {
            const seen = lastSeen(p.uid);
            return (
              <li key={p.id}>
                <span className="avatar sm">{p.name.slice(0, 1).toUpperCase()}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="ellipsis"><strong>{p.name}</strong>{p.role && <span className="muted"> · {p.role}</span>}</div>
                  <div className="faint small ellipsis"><code>{p.uid}</code>{seen && <> · last {seen.direction === 'in' ? 'entered' : seen.direction === 'out' ? 'left' : seen.direction === 'denied' ? 'refused at' : 'scanned in'} {ws.rooms.find(r => r.id === seen.roomId)?.name ?? ''} {fmtTime(seen.at)}</>}</div>
                </div>
                {canEdit && (
                  <div className="btn-row">
                    <button className="btn ghost icon sm" aria-label={`Edit ${p.name}`} onClick={() => setForm({ id: p.id, name: p.name, uid: p.uid, role: p.role ?? '' })}><Icon name="edit" size={15} /></button>
                    <button className="btn ghost icon sm" aria-label={`Remove ${p.name}`} disabled={busy} onClick={() => setRemoving(p)}><Icon name="trash" size={15} /></button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {removing && <Confirm title={`Remove ${removing.name}?`} danger confirmLabel="Remove" message="Their badge will be logged as unknown from now on. Their past entries stay in the log."
        onConfirm={() => save(people.filter(x => x.id !== removing.id))} onClose={() => setRemoving(null)} />}
    </Panel>
  );
}
