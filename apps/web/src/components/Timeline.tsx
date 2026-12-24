import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { usePeople } from '../lib/access-log';
import { NO_FILTER, useMembers, useTimeline, type Filter, type Item, type Kind } from '../lib/security';
import { useWorkspace } from '../lib/workspace';
import { Icon } from './icons';
import { Empty, ErrorBox, Loading } from './ui';

const KINDS: [Kind | '', string][] = [['', 'Everything'], ['access', 'Entered and left'], ['refused', 'Refused'], ['door', 'Doors'], ['device', 'Devices'], ['change', 'Changes']];
const dayLabel = (d: Date) => { const n = new Date(), y = new Date(Date.now() - 86400_000).toDateString(); return d.toDateString() === n.toDateString() ? 'Today' : d.toDateString() === y ? 'Yesterday' : d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: d.getFullYear() === n.getFullYear() ? undefined : 'numeric' }); };
const STATUS = { allowed: ['ok', 'Allowed'], refused: ['critical', 'Refused'], unknown: ['warning', 'Unknown badge'] } as const;

/** Everything that happened, newest first, by day. */
export function Timeline({ onRegister, start }: { onRegister: (uid: string) => void; start?: Partial<Filter> }) {
  const ws = useWorkspace(), people = usePeople(), members = useMembers();
  const [f, setF] = useState<Filter>({ ...NO_FILTER, ...start }), t = useTimeline(f), set = (p: Partial<Filter>) => setF(x => ({ ...x, ...p }));
  const days = useMemo(() => { const out: { day: string; items: Item[] }[] = []; for (const i of t.items) { const day = dayLabel(new Date(i.at)); if (out.at(-1)?.day === day) out.at(-1)!.items.push(i); else out.push({ day, items: [i] }); } return out; }, [t.items]);
  const filtered = JSON.stringify(f) !== JSON.stringify(NO_FILTER), room = (id: string | null) => ws.rooms.find(r => r.id === id);
  return (
    <section className="panel">
      <div className="tl-filters" data-tour="access-filters">
        <div className="chips-scroll" role="group" aria-label="What">{KINDS.map(([k, l]) => <button key={k} aria-pressed={f.kind === k} className={f.kind === k ? 'on' : ''} onClick={() => set({ kind: k })}>{l}</button>)}</div>
        <div className="tl-selects">
          <select className="input" aria-label="Room" value={f.roomId} onChange={e => set({ roomId: e.target.value })}><option value="">All rooms</option>{ws.rooms.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
          <select className="input" aria-label="Person" value={f.who} onChange={e => set({ who: e.target.value })}><option value="">Everyone</option>
            {people.length > 0 && <optgroup label="Badges">{people.map(p => <option key={p.id} value={`p:${p.id}`}>{p.name}</option>)}</optgroup>}
            {members.data && members.data.length > 0 && <optgroup label="Accounts">{members.data.map(m => <option key={m.id} value={`a:${m.id}`}>{m.name ?? 'Without a name'}</option>)}</optgroup>}</select>
          <label><span>From</span><input className="input" type="date" max={f.to || undefined} value={f.from} onChange={e => set({ from: e.target.value })} /></label>
          <label><span>To</span><input className="input" type="date" min={f.from || undefined} value={f.to} onChange={e => set({ to: e.target.value })} /></label>
          {filtered && <button className="btn ghost sm" onClick={() => setF(NO_FILTER)}><Icon name="close" size={13} />Clear</button>}
        </div>
      </div>
      {t.error && <div style={{ padding: 16 }}><ErrorBox error={t.error} retry={t.reload} /></div>}
      {!t.ready && !t.error ? <Loading /> : !t.items.length && !t.error ? (filtered ? <Empty title="Nothing matches these filters" action={<button className="btn" onClick={() => setF(NO_FILTER)}>Show everything</button>} />
        : <Empty title="Nothing recorded yet" action={ws.canEdit ? <Link className="btn primary" to="/devices/setup"><Icon name="chip" size={15} />Set up a badge reader</Link> : undefined}>A badge reader at a door records who enters and leaves. Door sensors and changes to devices appear here too.</Empty>)
        : days.map(d => <section key={d.day} className="tl-day"><h3>{d.day}</h3><ol className="tl">{d.items.map(i => { const r = room(i.roomId), dev = ws.devices.find(x => x.id === i.deviceId), st = i.status && STATUS[i.status]; return (
          <li key={i.key} className={i.status === 'refused' || i.tone === 'critical' ? 'crit' : i.status === 'unknown' || i.tone ? 'warn' : i.kind}>
            <time dateTime={i.at} title={new Date(i.at).toLocaleString()}>{new Date(i.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time>
            <span className="tl-ico"><Icon name={i.icon} size={15} /></span>
            <div><div>{i.who && <strong>{i.who} </strong>}{i.text}{r && i.kind === 'access' && <> <Link to={`/rooms/${r.id}`}>{r.name}</Link></>}{r && i.kind === 'refused' && <> at <Link to={`/rooms/${r.id}`}>{r.name}</Link></>}{r && i.kind === 'door' && <> in <Link to={`/rooms/${r.id}`}>{r.name}</Link></>}</div>
              <div className="faint small">{[i.method, i.uid, (i.kind === 'access' || i.kind === 'refused' || i.kind === 'door') && dev?.name, i.kind === 'device' && r?.name].filter(Boolean).join(' · ')}</div></div>
            <span className="tl-end">{i.afterHours && <span className="badge warning">Outside hours</span>}{st && <span className={`badge ${st[0] === 'ok' ? 'normal' : st[0]}`}>{st[1]}</span>}
              {i.status === 'unknown' && ws.canEdit && i.uid && !people.some(p => p.uid === i.uid) && <button className="btn sm" onClick={() => onRegister(i.uid!)}>Register</button>}</span>
          </li>); })}</ol></section>)}
      {t.more && <div className="tl-more"><button className="btn" disabled={t.loading} onClick={t.older}>{t.loading && <span className="spinner" />}Show older</button></div>}
    </section>
  );
}
