import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { slugify, isValidSlug } from '@echo/shared';
import { sb, ok } from '../lib/supabase';
import { api } from '../lib/api';
import { useWorkspace } from '../lib/workspace';
import type { Room, RoomObject, Site } from '../lib/types';
import { asLayout } from '../lib/objects';
import { refit } from '../lib/layout';
import { deviceStatus } from '../lib/format';
import { TopBar } from '../components/Shell';
import { Icon } from '../components/icons';
import { Confirm, Empty, Modal, toast, toastError } from '../components/ui';
import { useIsMobile } from '../lib/use-mobile';

export default function Infrastructure() {
  const ws = useWorkspace();
  const nav = useNavigate();
  const [siteForm, setSiteForm] = useState<Site | 'new' | null>(null);
  const [roomForm, setRoomForm] = useState<{ siteId: string | null } | null>(null);
  const [delSite, setDelSite] = useState<Site | null>(null);
  const mobile = useIsMobile();
  const [editRoom, setEditRoom] = useState<Room | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const groups: { site: Site | null; rooms: Room[] }[] = [
    ...ws.sites.map(s => ({ site: s, rooms: ws.rooms.filter(r => r.site_id === s.id) })),
    { site: null, rooms: ws.rooms.filter(r => !r.site_id || !ws.sites.some(s => s.id === r.site_id)) }
  ].filter(g => g.site || g.rooms.length);

  return (
    <>
      <TopBar crumbs={[mobile ? 'Rooms' : 'Buildings & rooms']}>
        {ws.canEdit && <>
          <button className="btn sm" onClick={() => setSiteForm('new')}><Icon name="building" size={14} /><span className="hide-mobile">New building</span></button>
          <button className="btn sm primary" data-tour="new-room" onClick={() => setRoomForm({ siteId: ws.sites[0]?.id ?? null })}><Icon name="plus" size={14} />New room</button>
        </>}
      </TopBar>
      <div className="page">
        <div className="page-head"><div><h1>Buildings and rooms</h1><p>Buildings and rooms in {ws.org?.name}. Open a room to see it in 3D.</p></div></div>
        {ws.rooms.length === 0 && ws.sites.length === 0 ? (
          <div className="panel"><Empty title="Start by modelling a room" action={ws.canEdit && <button className="btn primary" onClick={() => setRoomForm({ siteId: null })}><Icon name="plus" size={14} />Create your first room</button>}>
            Rooms hold your racks, servers and IoT devices. You can group them under buildings later.
          </Empty></div>
        ) : (
          <div className="stack" style={{ gap: 18 }}>
            {groups.map(g => {
              const key = g.site?.id ?? 'none';
              const gDevices = ws.devices.filter(d => g.rooms.some(r => r.id === d.room_id));
              const gAlerts = ws.incidents.filter(i => g.rooms.some(r => r.id === i.room_id));
              const gOnline = gDevices.filter(d => d.connection === 'online').length;
              const open = !collapsed.has(key);
              return (
              <section className={`panel bld ${open ? 'open' : ''}`} key={key}>
                <div className="bld-head">
                  <button className="bld-toggle" aria-expanded={open} onClick={() => setCollapsed(c => { const n = new Set(c); if (n.has(key)) n.delete(key); else n.add(key); return n; })}>
                    <span className="bld-ico"><Icon name="building" size={20} /></span>
                    <span className="bld-title"><strong>{g.site?.name ?? 'Rooms without a building'}</strong>
                      <small>{g.site?.address ?? g.site?.description ?? (g.site ? 'No address' : 'Assign them to a building from the room settings')}</small></span>
                    <Icon name="chevron" size={16} className="bld-chev" />
                  </button>
                  <div className="bld-stats">
                    <span><b>{g.rooms.length}</b> room{g.rooms.length === 1 ? '' : 's'}</span>
                    <span><b>{gOnline}/{gDevices.length}</b> online</span>
                    <span className={gAlerts.length ? (gAlerts.some(i => i.severity === 'critical') ? 'crit' : 'warn') : ''}><b>{gAlerts.length}</b> open alert{gAlerts.length === 1 ? '' : 's'}</span>
                  </div>
                  {g.site && ws.canEdit && <div className="btn-row">
                    <button className="btn sm" onClick={() => setRoomForm({ siteId: g.site!.id })}><Icon name="plus" size={14} />Room</button>
                    <button className="btn sm ghost icon" aria-label="Edit building" title="Edit building" onClick={() => setSiteForm(g.site)}><Icon name="edit" size={14} /></button>
                    <button className="btn sm ghost icon danger" aria-label="Delete building" title="Delete building" onClick={() => setDelSite(g.site)}><Icon name="trash" size={14} /></button>
                  </div>}
                </div>
                {open && (g.rooms.length === 0 ? <Empty title="No rooms in this building yet" action={ws.canEdit && g.site && <button className="btn primary sm" onClick={() => setRoomForm({ siteId: g.site!.id })}><Icon name="plus" size={14} />Add a room</button>} /> : (
                  <div className="infra-rooms">{g.rooms.map(r => {
                    const ds = ws.devices.filter(d => d.room_id === r.id);
                    const st = ds.map(deviceStatus);
                    const c = { normal: st.filter(s => s === 'normal').length, warning: st.filter(s => s === 'warning').length, critical: st.filter(s => s === 'critical').length, offline: st.filter(s => s === 'offline').length };
                    const alerts = ws.incidents.filter(i => i.room_id === r.id);
                    const worst = c.critical ? 'critical' : c.warning ? 'warning' : ds.length && c.offline === ds.length ? 'offline' : ds.length ? 'normal' : 'offline';
                    return (
                      <div key={r.id} className={`infra-room ${worst}`} onClick={() => nav(`/rooms/${r.id}`)} role="link" tabIndex={0} onKeyDown={e => e.key === 'Enter' && nav(`/rooms/${r.id}`)}>
                        <div className="infra-room-top">
                          <span className={`room-ico ${worst}`}><Icon name="cube" size={18} /></span>
                          <span className="infra-room-name"><strong className="ellipsis">{r.name}</strong><code className="faint">{r.slug}</code></span>
                          {ws.canEdit && <button className="btn ghost icon sm" aria-label={`Edit ${r.name}`} title="Room settings" onClick={e => { e.stopPropagation(); setEditRoom(r); }}><Icon name="edit" size={14} /></button>}
                        </div>
                        <div className="infra-room-stats">
                          <span><Icon name="device" size={14} />{ds.length} device{ds.length === 1 ? '' : 's'}</span>
                          <span className={alerts.length ? (alerts.some(i => i.severity === 'critical') ? 'crit' : 'warn') : 'faint'}><Icon name="alert" size={14} />{alerts.length} alert{alerts.length === 1 ? '' : 's'}</span>
                          <span className="faint">{Number(r.width_m)}×{Number(r.depth_m)} m</span>
                        </div>
                        <div className="healthbar" title={`${c.normal} normal · ${c.warning} warning · ${c.critical} critical · ${c.offline} offline`}>
                          {ds.length ? (['normal', 'warning', 'critical', 'offline'] as const).map(k => c[k] > 0 && <span key={k} style={{ width: `${(c[k] / ds.length) * 100}%`, background: `var(--${k === 'normal' ? 'ok' : k === 'warning' ? 'warn' : k === 'critical' ? 'crit' : 'off'})` }} />) : null}
                        </div>
                        <div className="infra-room-foot faint small"><span>{c.normal} ok · {c.warning + c.critical} alerting · {c.offline} offline</span><span className="open-3d">Open 3D<Icon name="chevron" size={12} /></span></div>
                      </div>
                    );
                  })}</div>
                ))}
              </section>
              );
            })}
          </div>
        )}
      </div>
      {siteForm && <SiteForm site={siteForm === 'new' ? null : siteForm} onClose={() => setSiteForm(null)} />}
      {editRoom && <RoomForm room={editRoom} onClose={() => setEditRoom(null)} />}
      {roomForm && <RoomForm siteId={roomForm.siteId} onClose={() => setRoomForm(null)} onCreated={r => nav(`/rooms/${r.id}`)} />}
      {delSite && <Confirm title={`Delete ${delSite.name}?`} danger confirmLabel="Delete building"
        message="The building is removed. Its rooms are kept and appear under “Rooms without a building”."
        onConfirm={async () => { ok(await sb().from('sites').delete().eq('id', delSite.id)); await ws.reload(['sites', 'rooms']); }} onClose={() => setDelSite(null)} />}
    </>
  );
}

function SiteForm({ site, onClose }: { site: Site | null; onClose: () => void }) {
  const ws = useWorkspace();
  const [name, setName] = useState(site?.name ?? '');
  const [address, setAddress] = useState(site?.address ?? '');
  const [description, setDescription] = useState(site?.description ?? '');
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={site ? 'Edit building' : 'New building'} onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" disabled={busy || !name.trim()} onClick={async () => {
        setBusy(true);
        try {
          const row = { name: name.trim(), address: address.trim() || null, description: description.trim() || null };
          if (site) ok(await sb().from('sites').update(row).eq('id', site.id).select('id').single());
          else ok(await sb().from('sites').insert({ ...row, org_id: ws.org!.id }).select('id').single());
          await ws.reload(['sites']); onClose();
        } catch (e) { toastError(e); } finally { setBusy(false); }
      }}>{busy && <span className="spinner" />}Save</button>
    </>}>
      <div className="stack">
        <label className="field"><span>Name</span><input className="input" maxLength={80} value={name} onChange={e => setName(e.target.value)} placeholder="Headquarters" /></label>
        <label className="field"><span>Address</span><input className="input" maxLength={200} value={address} onChange={e => setAddress(e.target.value)} /></label>
        <label className="field"><span>Description</span><textarea className="input" maxLength={1000} value={description} onChange={e => setDescription(e.target.value)} /></label>
      </div>
    </Modal>
  );
}

/** After a resize: what is now outside or in a wall goes to the nearest free place, devices included. */
async function fitContents(room: Room): Promise<{ moved: number; stuck: number }> {
  const objs = (ok(await sb().from('room_objects').select('*').eq('room_id', room.id)) ?? []) as RoomObject[];
  const w = Number(room.width_m), d = Number(room.depth_m), h = Number(room.height_m);
  const r = refit(objs.map(asLayout), { w, d, h, outline: room.plan?.outline ?? null, areas: room.plan?.areas ?? [] });
  for (const o of r.objs) if (r.moved.includes(o.id)) ok(await sb().from('room_objects').update({ x: o.x, y: o.y, z: o.z, rotation_y: o.rotation_y }).eq('id', o.id).select('id').single());
  const devices = (ok(await sb().from('devices').select('id, pos_x, pos_y, pos_z').eq('room_id', room.id).eq('placed', true)) ?? []) as { id: string; pos_x: number; pos_y: number; pos_z: number }[];
  let moved = r.moved.length;
  for (const v of devices) {
    const at = { pos_x: clamp(v.pos_x, w / 2 - 0.05), pos_y: Math.min(Number(v.pos_y), h - 0.05), pos_z: clamp(v.pos_z, d / 2 - 0.05) };
    if (at.pos_x === Number(v.pos_x) && at.pos_y === Number(v.pos_y) && at.pos_z === Number(v.pos_z)) continue;
    ok(await sb().from('devices').update(at).eq('id', v.id).select('id').single()); moved++;
  }
  return { moved, stuck: r.stuck.length };
}
const clamp = (v: number, m: number) => Math.max(-m, Math.min(m, Number(v)));

export function RoomForm({ room, siteId, onClose, onCreated, onDelete }: { room?: Room; siteId?: string | null; onClose: () => void; onCreated?: (r: Room) => void; onDelete?: () => void }) {
  const ws = useWorkspace();
  const [f, setF] = useState({
    name: room?.name ?? '', slug: room?.slug ?? '', description: room?.description ?? '', site_id: room?.site_id ?? siteId ?? '',
    width_m: Number(room?.width_m ?? 10), depth_m: Number(room?.depth_m ?? 8), height_m: Number(room?.height_m ?? 3)
  });
  const [slugTouched, setSlugTouched] = useState(Boolean(room));
  const [busy, setBusy] = useState(false);
  const slug = slugTouched ? f.slug : slugify(f.name, 'room');
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF(p => ({ ...p, [k]: k.endsWith('_m') ? Number(e.target.value) : e.target.value }));
  const roomDevices = room ? ws.devices.filter(d => d.room_id === room.id).length : 0;
  const drawn = Boolean(room?.plan?.outline?.length);

  async function save() {
    setBusy(true);
    try {
      if (!isValidSlug(slug)) throw new Error('Identifier: lowercase letters, digits and dashes (max 32).');
      const row = { name: f.name.trim(), description: f.description.trim() || null, site_id: f.site_id || null, width_m: f.width_m, depth_m: f.depth_m, height_m: f.height_m };
      if (room) {
        ok(await sb().from('rooms').update(row).eq('id', room.id).select('id').single());
        const moved = f.width_m !== Number(room.width_m) || f.depth_m !== Number(room.depth_m) || f.height_m !== Number(room.height_m) ? await fitContents({ ...room, ...row }) : null;
        if (moved && (moved.moved || moved.stuck)) toast(moved.stuck ? `The new size leaves no place for ${moved.stuck} object${moved.stuck > 1 ? 's' : ''}. Open Edit layout to sort it out.` : `${moved.moved} object${moved.moved > 1 ? 's' : ''} moved to fit the new size.`, moved.stuck ? 'error' : 'info');
        if (slug !== room.slug) {
          const r = await api<{ rerouted: number }>(`/api/rooms/${room.id}/slug`, { method: 'PATCH', body: { slug } });
          toast(`Identifier changed; ${r.rerouted} device topic(s) updated`, 'success');
        }
        await ws.reload(['rooms', 'devices']);
        onClose();
      } else {
        const created = ok(await sb().from('rooms').insert({ ...row, slug, org_id: ws.org!.id }).select('*').single()) as Room;
        await ws.reload(['rooms']);
        onClose();
        onCreated?.(created);
      }
    } catch (e) { toastError(e); } finally { setBusy(false); }
  }

  return (
    <Modal title={room ? `Room settings` : 'New room'} onClose={onClose} footer={<>
      {room && onDelete && ws.canEdit && <button className="btn danger" style={{ marginRight: 'auto' }} onClick={onDelete}><Icon name="trash" size={14} />Delete room</button>}
      <button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" disabled={busy || !f.name.trim() || !ws.canEdit} onClick={save}>{busy && <span className="spinner" />}{room ? 'Save' : 'Create room'}</button>
    </>}>
      <div className="form-grid">
        <label className="field"><span>Name</span><input className="input" maxLength={80} value={f.name} onChange={set('name')} placeholder="Server room 1" /></label>
        <label className="field"><span>Identifier (MQTT)</span><input className="input mono" maxLength={32} value={slug} onChange={e => { setSlugTouched(true); setF(p => ({ ...p, slug: e.target.value.toLowerCase() })); }} />
          {room && slug !== room.slug && <small style={{ color: 'var(--warn)' }}>Changes the topics of {roomDevices} device(s). Old topics stay accepted for 7 days.</small>}</label>
        <label className="field full"><span>Building</span><select className="input" value={f.site_id} onChange={set('site_id')}>
          <option value="">No building</option>{ws.sites.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select></label>
        <label className="field full"><span>Description</span><textarea className="input" maxLength={1000} value={f.description} onChange={set('description')} /></label>
        <label className="field"><span>Width (m)</span><input className="input" type="number" min={2} max={200} step={0.5} value={f.width_m} onChange={set('width_m')} disabled={drawn} /></label>
        <label className="field"><span>Depth (m)</span><input className="input" type="number" min={2} max={200} step={0.5} value={f.depth_m} onChange={set('depth_m')} disabled={drawn} /></label>
        <label className="field"><span>Ceiling height (m)</span><input className="input" type="number" min={2} max={20} step={0.1} value={f.height_m} onChange={set('height_m')} /></label>
        {drawn && <small className="faint full">Width and depth come from the room shape drawn in the plan editor (Edit layout).</small>}
      </div>
    </Modal>
  );
}
