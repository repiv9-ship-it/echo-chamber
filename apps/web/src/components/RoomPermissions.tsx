import { useState } from 'react';
import { Link } from 'react-router-dom';
import { usePeople } from '../lib/access-log';
import { api } from '../lib/api';
import { needsUpdate, type Grant } from '../lib/security';
import { ok, sb } from '../lib/supabase';
import type { Room } from '../lib/types';
import { useAsync, useWorkspace } from '../lib/workspace';
import { Icon } from './icons';
import { Confirm, Empty, ErrorBox, Loading, Panel, toast, toastError } from './ui';

export const UpdateNeeded = () => <div className="notice warn"><Icon name="alert" /><span>This part needs the newest database update (20261223120000_device_setup_and_security.sql). Run it once in the Supabase SQL editor, then reload this page.</span></div>;

/** Who may enter which room. Checked by the server at every badge scan. */
export function RoomPermissions() {
  const ws = useWorkspace(), people = usePeople();
  const grants = useAsync(async () => { const r = await sb().from('room_access_grants').select('*').eq('org_id', ws.org!.id).is('revoked_at', null).order('person_name'); return needsUpdate(r.error) ? null : ok(r) as Grant[]; }, [ws.org?.id]);
  if (!ws.canEdit) return <Empty title="Only for owners and admins">They decide who may enter which room.</Empty>;
  if (grants.error) return <ErrorBox error={grants.error} retry={grants.reload} />;
  if (grants.data === undefined) return <Loading />;
  if (grants.data === null) return <UpdateNeeded />;
  if (!ws.rooms.length) return <Empty title="No rooms yet" action={<Link className="btn primary" to="/infrastructure">Make a room</Link>} />;
  return <>
    <div className="notice" style={{ marginBottom: 14 }}><Icon name="shield" /><span>In an open room every registered badge may enter. In a restricted room only the people you list. Other scans are recorded as refused and open an investigation. Echo Chamber does not lock doors itself.</span></div>
    <div className="perm-grid">{ws.rooms.map(r => <RoomCard key={r.id} room={r} grants={grants.data!.filter(g => g.room_id === r.id)} people={people} done={async () => { grants.reload(); await ws.reload(['rooms']); }} />)}</div>
  </>;
}

function RoomCard({ room, grants, people, done }: { room: Room; grants: Grant[]; people: ReturnType<typeof usePeople>; done: () => Promise<void> }) {
  const [busy, setBusy] = useState(false), [person, setPerson] = useState(''), [until, setUntil] = useState(''), [revoke, setRevoke] = useState<Grant | null>(null);
  const restricted = room.access_mode === 'restricted', now = Date.now(), expired = (g: Grant) => g.valid_until !== null && Date.parse(g.valid_until) <= now;
  const free = people.filter(p => !grants.some(g => g.person_id === p.id)), today = new Date(now - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  const run = async (what: () => Promise<unknown>, said: string) => { setBusy(true); try { await what(); await done(); toast(said, 'success'); } catch (e) { toastError(e); } finally { setBusy(false); } };
  const mode = (m: 'open' | 'restricted') => m !== (room.access_mode ?? 'open') && run(() => api(`/api/rooms/${room.id}/access`, { method: 'PATCH', body: { mode: m } }), m === 'restricted' ? `${room.name} is restricted now` : `${room.name} is open to all registered badges`);
  const add = () => run(async () => { await api(`/api/rooms/${room.id}/grants`, { body: { personId: person, validUntil: until ? new Date(`${until}T23:59:59`).toISOString() : null } }); setPerson(''); setUntil(''); }, 'Permission given');
  return (
    <Panel title={<span className="row"><Icon name="cube" size={15} />{room.name}</span>} actions={<div className="seg sm" role="group" aria-label={`Access to ${room.name}`}>
      <button disabled={busy} aria-pressed={!restricted} className={!restricted ? 'active' : ''} onClick={() => mode('open')}>Open</button><button disabled={busy} aria-pressed={restricted} className={restricted ? 'active' : ''} onClick={() => mode('restricted')}>Restricted</button></div>}>
      {restricted && !grants.some(g => !expired(g)) && <div className="notice warn small" style={{ marginBottom: 10 }}><Icon name="alert" />Nobody has permission, so every scan is refused.</div>}
      {!restricted && !grants.length ? <p className="faint small" style={{ margin: 0 }}>Every registered badge may enter.</p> : <>
        <ul className="grants">{grants.map(g => <li key={g.id}><span className="avatar sm">{g.person_name.slice(0, 1).toUpperCase()}</span><div><strong>{g.person_name}</strong>
          <div className={`small ${expired(g) ? 'bad' : 'faint'}`}>{g.valid_until ? `${expired(g) ? 'Ended' : 'Until'} ${new Date(g.valid_until).toLocaleDateString()}` : 'No end date'}{!restricted && ', used when the room is restricted'}</div></div>
          <button className="btn ghost sm" disabled={busy} onClick={() => setRevoke(g)}>Remove</button></li>)}</ul>
      </>}
      {people.length === 0 ? restricted && <Link className="small" to="/access?tab=people">Register people first</Link> : restricted && free.length > 0 && <form className="grant-add" onSubmit={e => { e.preventDefault(); void add(); }}>
        <select className="input" aria-label="Person" value={person} onChange={e => setPerson(e.target.value)}><option value="">Add a person…</option>{free.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        {person && <><label className="small"><span className="faint">Until (optional)</span><input className="input" type="date" min={today} value={until} onChange={e => setUntil(e.target.value)} /></label><button className="btn primary" disabled={busy}>Give permission</button></>}
      </form>}
      {revoke && <Confirm title={`Remove ${revoke.person_name}?`} danger confirmLabel="Remove" message={`Their badge will be refused at ${room.name}${restricted ? '' : ' when it is restricted'}. The history stays.`} onConfirm={() => run(() => api(`/api/grants/${revoke.id}`, { method: 'DELETE' }), 'Permission removed')} onClose={() => setRevoke(null)} />}
    </Panel>
  );
}
