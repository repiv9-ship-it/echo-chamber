import { sceneState } from '../lib/scene-state';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { sb, ok } from '../lib/supabase';
import { api } from '../lib/api';
import { useIsMobile } from '../lib/use-mobile';
import { useAsync, useNow, useWorkspace } from '../lib/workspace';
import type { Device, ObjectKind, Room, RoomObject } from '../lib/types';
import { deviceStatus, formatValue, metricLabel, timeAgo } from '../lib/format';
import { asLayout } from '../lib/objects';
import { OBJECT_DEFAULTS, prefersLowPower, RoomScene, toSceneObject, type Hit, type Mode, type SceneDevice } from '../three/RoomScene';
import { TopBar } from '../components/Shell';
import { Icon } from '../components/icons';
import { Confirm, Empty, ErrorBox, Loading, Modal, Status, toast, toastError } from '../components/ui';
import { RoomForm } from './Infrastructure';
import { carried, findFreeSpot, fitsInside, inPartition, onWall, refit, resolvePlacement, settle, WALL_KINDS, type RoomDims } from '../lib/layout';
import { AREA_TYPES, areaAccent, boundsOf, cleanPlan, FLOOR_FINISHES, newId, outlineOf, polygonArea, type Area, type AreaType, type FloorKey, type Pt, type RoomPlan, type WallStyle } from '../lib/plan';
import { RoomAccess } from '../components/RoomAccess';
import { PlanEditor, type PlanObject, type PlanSel, type PlanTool } from '../components/PlanEditor';
import { Library } from '../components/Library';
import { PhotoSession, type PhotoBuild } from '../components/PhotoSession';
import { photoTypeName } from '../lib/photo-room';
import { AssetIcon } from '../components/AssetIcon';
import { MaterialIcon } from '../components/MaterialIcon';
import { materialIcon } from '../lib/materials';
import { catalogEntry, type CatalogEntry } from '../three/catalog';

type Draft = Omit<RoomObject, 'id' | 'org_id' | 'room_id'> & { id: string; isNew?: boolean };
type Sel = { type: 'device' | 'object' | 'area' | 'room'; id: string } | null;
type View = '2d' | 'split' | '3d';
const MIGRATION = 'supabase/migrations/20261218120000_room_plans.sql';

export default function RoomPage() {
  const { id } = useParams();
  const ws = useWorkspace();
  const nav = useNavigate();
  const room = ws.rooms.find(r => r.id === id);
  const objects = useAsync(async () => ok(await sb().from('room_objects').select('*').eq('room_id', id!).order('created_at')) as RoomObject[], [id]);
  const lowDefault = ws.profile?.preferences?.lowPower3d ?? prefersLowPower();
  const [lowPower, setLowPower] = useState(lowDefault);
  const [mode, setMode] = useState<Mode>('view');
  const [selected, setSelected] = useState<Sel>(null);
  const [placing, setPlacing] = useState<{ deviceId: string; hit: Hit | null; rotation: number } | null>(null);
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [planDraft, setPlanDraft] = useState<RoomPlan | null>(null);
  const [view, setView] = useState<View>(() => (window.innerWidth >= 1280 ? 'split' : '2d'));
  const [tool, setTool] = useState<PlanTool>('select');
  const [tab, setTab] = useState<'library' | 'room'>('library');
  const [fitKey, setFitKey] = useState(0);
  const [editRoom, setEditRoom] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [assign, setAssign] = useState(false);
  const [photoSession, setPhotoSession] = useState(false);
  const [askDiscard, setAskDiscard] = useState(false);
  const mobile = useIsMobile();
  const stage = useRef<HTMLDivElement>(null);
  const buildPanel = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<RoomScene | null>(null);

  // The room's plan: the draft being edited, else the saved one (missing until the room_plans migration is applied).
  const savedPlan: RoomPlan = room?.plan && typeof room.plan === 'object' ? room.plan : {};
  const plan = planDraft ?? savedPlan;
  const planKey = JSON.stringify(plan);
  const outline = useMemo(() => outlineOf(plan, Number(room?.width_m ?? 10), Number(room?.depth_m ?? 8)), [planKey, room?.width_m, room?.depth_m]); // eslint-disable-line react-hooks/exhaustive-deps
  const size = plan.outline?.length ? boundsOf(outline) : { w: Number(room?.width_m ?? 10), d: Number(room?.depth_m ?? 8) };
  const dims: RoomDims = { w: size.w, d: size.d, h: Number(room?.height_m ?? 3), outline: plan.outline ?? null, areas: plan.areas ?? [] };

  const devices = ws.devices.filter(d => d.room_id === id);
  const sceneDevices: SceneDevice[] = useMemo(() => devices.map(d => {
    const p = placing?.deviceId === d.id && placing.hit;
    return { id: d.id, name: d.name, status: deviceStatus(d), placed: Boolean(p) || d.placed,
      x: p ? p.x : Number(d.pos_x), y: p ? p.y : Number(d.pos_y), z: p ? p.z : Number(d.pos_z), rotation: placing?.deviceId === d.id ? placing.rotation : Number(d.rotation_y) };
  }), [devices, placing]);

  // create / dispose the scene
  useEffect(() => {
    if (!host.current || !room) return;
    let s: RoomScene;
    try { s = new RoomScene(host.current, lowPower); } catch { toast('3D is not available on this device (WebGL disabled).', 'error'); return; }
    scene.current = s;
    return () => { s.dispose(); scene.current = null; };
  }, [room?.id, lowPower]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (room) scene.current?.setRoom(size.w, size.d, Number(room.height_m), plan, mode === 'layout'); }, [planKey, room?.width_m, room?.depth_m, room?.height_m, lowPower]); // eslint-disable-line react-hooks/exhaustive-deps
  const shownObjects = drafts ?? objects.data ?? [];
  useEffect(() => { scene.current?.setObjects(shownObjects.map(toSceneObject)); }, [shownObjects, lowPower]);
  useEffect(() => { scene.current?.setDevices(sceneDevices); }, [sceneDevices, lowPower]);
  // Live state in 3D: doors follow their door sensor, equipment near an alerting sensor is highlighted.
  const live = useMemo(() => sceneState(devices, ws.sensors, shownObjects), [devices, ws.sensors, shownObjects]);
  useEffect(() => { scene.current?.setDoors(live.openDoors); scene.current?.setRisk(live.risk); }, [live, lowPower]);
  useEffect(() => { scene.current?.setMode(mode); }, [mode, lowPower]);
  useEffect(() => { scene.current?.select(selected?.type === 'object' || selected?.type === 'device' ? selected.id : null); }, [selected, lowPower]);
  useEffect(() => {
    const s = scene.current;
    if (!s) return;
    s.onSelect = sel => setSelected(sel);
    s.onSurfaceClick = hit => { if (placing) setPlacing(p => p && { ...p, hit }); };
    // Drag and drop: the scene asks where a dragged object may go; walls, other objects and door swings block it.
    s.validateMove = validateMove;
    s.onObjectMoved = onObjectMoved;
  });

  // Keyboard shortcuts in layout mode: R rotates, Delete removes, arrows nudge by 5 cm
  useEffect(() => {
    if (mode !== 'layout') return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest('input, textarea, select')) return;
      if (selected?.type === 'area' && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); removeArea(selected.id); return; }
      if (!selected || selected.type !== 'object') return;
      if (e.key === 'r' || e.key === 'R') { e.preventDefault(); rotateSelected(e.shiftKey ? 15 : 90); }
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removeObject(selected.id); }
      else if (e.key.startsWith('Arrow')) {
        e.preventDefault();
        const dx = e.key === 'ArrowLeft' ? -0.05 : e.key === 'ArrowRight' ? 0.05 : 0, dz = e.key === 'ArrowUp' ? -0.05 : e.key === 'ArrowDown' ? 0.05 : 0;
        moveSelected(dx, dz);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // /rooms/:id?place=<deviceId> (from the device page): start placing an unplaced device, or select a placed one.
  const [params, setParams] = useSearchParams();
  const placeParam = params.get('place');
  const target = placeParam ? devices.find(d => d.id === placeParam) : undefined;
  useEffect(() => {
    if (!target || objects.loading) return;
    if (target.placed) setSelected({ type: 'device', id: target.id });
    else startPlacing(target);
    setParams(p => { p.delete('place'); return p; }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target?.id, objects.loading]);

  if (!room) return <><TopBar crumbs={[<Link to="/infrastructure">Rooms</Link>, 'Room']} /><div className="page"><Empty title="Room not found">It may have been deleted, or it belongs to another workspace.</Empty></div></>;

  const selDevice = selected?.type === 'device' ? ws.devices.find(d => d.id === selected.id) : null;
  const selDraft = selected?.type === 'object' && drafts ? drafts.find(o => o.id === selected.id) : null;
  const selObject = selected?.type === 'object' ? shownObjects.find(o => o.id === selected.id) : null;
  const selArea = selected?.type === 'area' ? plan.areas?.find(a => a.id === selected.id) ?? null : null;
  const layout = mode === 'layout' && drafts;

  function validateMove(oid: string, x: number, z: number) {
    const cur = drafts?.find(o => o.id === oid);
    if (!cur) return { x, z, rotation: 0, ok: false };
    const r = resolvePlacement(asLayout(cur), x, z, (drafts ?? []).filter(o => !loadOf(cur).has(o.id)).map(asLayout), dims, true);
    return { x: r.obj.x, z: r.obj.z, rotation: r.obj.rotation_y, ok: r.ok, y: r.obj.y };
  }
  /** What stands on an object moves with it, so it is never in its way. */
  const loadOf = (o: Draft) => carried(asLayout(o), asLayout(o), (drafts ?? []).map(asLayout));
  function onObjectMoved(oid: string, x: number, z: number, rotation: number) {
    if (Number.isNaN(x)) { setDrafts(ds => ds && [...ds]); toast('That spot is taken. The object went back to where it was.', 'error'); return; }
    setDrafts(ds => {
      const cur = ds!.find(o => o.id === oid);
      if (!cur) return ds;
      const all = ds!.filter(o => !loadOf(cur).has(o.id)).map(asLayout), r = resolvePlacement(asLayout({ ...cur, x, z, rotation_y: rotation }), x, z, all, dims, true);
      if (!r.ok) return [...ds!];
      return withLoad(ds!, cur, { ...cur, props: checked(cur.props), x: r.obj.x, z: r.obj.z, y: r.obj.y, rotation_y: r.obj.rotation_y });
    });
  }

  /** Applies a change to the selected object only if the result is free (no overlap, inside the room). */
  function tryUpdate(oid: string, patch: Partial<Draft>, quiet = false) {
    setDrafts(ds => {
      if (!ds) return ds;
      const cur = ds.find(o => o.id === oid);
      if (!cur) return ds;
      const cand = { ...cur, ...patch }, turning = patch.rotation_y !== undefined || patch.width_m !== undefined || patch.depth_m !== undefined;
      const r = resolvePlacement(asLayout(cand), Number(cand.x), Number(cand.z), ds.filter(o => !loadOf(cur).has(o.id)).map(asLayout), dims, turning);
      if (!r.ok) { if (!quiet) toast(r.tooTall ? `It is too tall for the ${dims.h} m ceiling.` : r.wall ? 'It would stand in a wall.' : r.outside ? 'It would stick out of the room.' : `No room there: it would overlap ${labelOf(ds.find(o => o.id === r.blockedBy?.id))}.`, 'error'); return ds; }
      return withLoad(ds, cur, { ...cand, props: patch.x !== undefined || patch.z !== undefined ? checked(cand.props) : cand.props, x: r.obj.x, z: r.obj.z, y: r.obj.y, rotation_y: r.obj.rotation_y });
    });
  }
  function rotateSelected(deg = 90) { if (selected?.type === 'object') { const o = drafts?.find(d => d.id === selected.id); if (o && !onWall(asLayout(o))) setAngle(o.id, Number(o.rotation_y) * 180 / Math.PI + deg); } }
  const setAngle = (oid: string, deg: number) => tryUpdate(oid, { rotation_y: ((((Math.round(deg) % 360) + 360) % 360) * Math.PI) / 180 });
  function moveSelected(dx: number, dz: number) { if (selected?.type === 'object') { const o = drafts?.find(d => d.id === selected.id); if (o) tryUpdate(o.id, { x: Number(o.x) + dx, z: Number(o.z) + dz }, true); } }

  function startPlacing(d: Device) {
    setDrafts(null); setPlanDraft(null);
    setMode('place');
    setSelected({ type: 'device', id: d.id });
    setPlacing({ deviceId: d.id, hit: d.placed ? { x: Number(d.pos_x), y: Number(d.pos_y), z: Number(d.pos_z) } : null, rotation: Number(d.rotation_y) });
  }

  async function savePlacement() {
    if (!placing?.hit) return;
    setBusy(true);
    try {
      const patch = { placed: true, pos_x: placing.hit.x, pos_y: placing.hit.y, pos_z: placing.hit.z, rotation_y: placing.rotation };
      ok(await sb().from('devices').update(patch).eq('id', placing.deviceId).select('id').single());
      ws.patchDevice({ id: placing.deviceId, ...patch });
      toast('Position saved', 'success');
      setPlacing(null); setMode('view');
    } catch (e) { toastError(e); } finally { setBusy(false); }
  }

  async function unplace(d: Device) {
    try {
      ok(await sb().from('devices').update({ placed: false }).eq('id', d.id).select('id').single());
      ws.patchDevice({ id: d.id, placed: false });
    } catch (e) { toastError(e); }
  }

  function startLayout() {
    setPlacing(null);
    setDrafts((objects.data ?? []).map(o => ({ ...o })));
    setPlanDraft(null);
    setTool('select');
    setMode('layout');
    setSelected(null);
  }
  /** Phones show the plan or the library, not both: go to the one that matters now. */
  const show = (el: { current: HTMLElement | null }) => { if (mobile) requestAnimationFrame(() => el.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })); };
  const changed = () => planDraft !== null || JSON.stringify(drafts) !== JSON.stringify(objects.data ?? []);
  const discard = () => (changed() ? setAskDiscard(true) : endLayout());
  const removeObject = (oid: string) => { setDrafts(ds => settled(ds!.filter(o => o.id !== oid), dims)); setSelected(null); };
  function endLayout() { setDrafts(null); setPlanDraft(null); setTool('select'); setMode('view'); setSelected(null); }

  /** The guided photo session ends here: its result opens in the layout editor as unsaved changes. */
  function buildFromPhotos(b: PhotoBuild) {
    startLayout();
    const n = new Map<string, number>();
    const made = b.placed.map((p): Draft => {
      const name = p.model.kind === 'item' || p.found.type === 'glass_wall' ? photoTypeName(p.found.type) : p.model.name, k = (n.get(name) ?? 0) + 1;
      n.set(name, k);
      return { id: `new-${crypto.randomUUID()}`, isNew: true, kind: p.kind, label: k > 1 ? `${name} ${k}` : name, x: p.x, y: p.y, z: p.z, rotation_y: p.rotation_y, width_m: p.width_m!, depth_m: p.depth_m!, height_m: p.height_m!,
        props: { est: Math.round((p.found.err ?? 0.5) * 100) / 100, ...(p.model.item ? { item: p.model.item, mount: p.model.mount, ...(p.model.surface != null ? { surface: p.model.surface } : {}) } : {}) } };
    });
    setDrafts([...(b.replace ? [] : (objects.data ?? []).map(o => ({ ...o }))), ...made]);
    setPlanDraft({ ...savedPlan, size: b.size, ...(b.sizeChanged ? { outline: rectOutline(b.w, b.d), areas: b.areas } : {}), ...(b.floor ? { floor: b.floor } : {}) });
    setFitKey(k => k + 1);
    setPhotoSession(false);
    toast(`${made.length} objects placed. Check them, then save the layout.`, 'success');
  }

  function place(base: Draft, what: string) {
    const spot = findFreeSpot(asLayout(base), (drafts ?? []).map(asLayout), dims);
    if (!spot) { toast(`There is no free space left for ${what} in this room.`, 'error'); return; }
    const same = (drafts ?? []).filter(o => o.kind === base.kind && (o.kind !== 'item' || o.props?.item === base.props.item)).length;
    const draft: Draft = { ...base, x: spot.x, y: spot.y, z: spot.z, rotation_y: spot.rotation_y, label: same ? `${base.label} ${same + 1}` : base.label };
    setDrafts(ds => [...(ds ?? []), draft]);
    setSelected({ type: 'object', id: draft.id });
    show(stage);
  }
  function addObject(kind: ObjectKind, at?: { x: number; z: number }) {
    const def = OBJECT_DEFAULTS[kind];
    place({ id: `new-${crypto.randomUUID()}`, isNew: true, kind, label: def.label, x: at?.x ?? 0, y: kind === 'window' ? 1.0 : 0, z: at?.z ?? (WALL_KINDS.has(kind) ? -dims.d / 2 : 0),
      rotation_y: 0, width_m: def.w, depth_m: def.d, height_m: def.h, props: {} }, `a ${def.label.toLowerCase()}`);
  }
  function addItem(e: CatalogEntry, at?: { x: number; z: number }) {
    place({ id: `new-${crypto.randomUUID()}`, isNew: true, kind: 'item', label: e.name, x: at?.x ?? 0, y: e.mount === 'wall' ? e.elev || 1.2 : 0, z: at?.z ?? (e.mount === 'wall' ? -dims.d / 2 : 0),
      rotation_y: 0, width_m: e.w, depth_m: e.d, height_m: e.h, props: { item: e.id, mount: e.mount, ...(e.surface != null ? { surface: e.surface } : {}) } }, e.name.toLowerCase());
  }
  function dropAt(dt: DataTransfer, x: number, z: number) {
    const k = dt.getData('application/x-echo-object') as ObjectKind;
    if (k && OBJECT_DEFAULTS[k]) { addObject(k, { x, z }); return; }
    const itemId = dt.getData('application/x-echo-item'), e = itemId ? catalogEntry(itemId) : null;
    if (e) addItem(e, { x, z });
  }
  function duplicateSelected(o: Draft) {
    if (o.kind === 'item') { const e = catalogEntry(String(o.props.item)); if (e) addItem({ ...e, w: Number(o.width_m), d: Number(o.depth_m), h: Number(o.height_m) }, { x: Number(o.x) + 0.6, z: Number(o.z) }); }
    else addObject(o.kind, { x: Number(o.x) + 0.6, z: Number(o.z) });
  }

  // ---- room shape and areas
  const editPlan = (patch: Partial<RoomPlan>) => setPlanDraft(p => ({ ...(p ?? savedPlan), ...patch }));
  function setOutline(pts: Pt[]) {
    const b = boundsOf(pts);
    if (b.w > 200 || b.d > 200) { toast('A room can be at most 200 m across.', 'error'); return; }
    editPlan({ outline: outlineOf({ outline: pts }, 0, 0) });
  }
  function addArea(pts: Pt[]) {
    const used = new Set((plan.areas ?? []).map(x => x.name));
    let n = 1; while (used.has(`Area ${n}`)) n++;                  // first unused number, not the count
    const a: Area = { id: newId('a'), name: `Area ${n}`, type: 'zone', pts };
    editPlan({ areas: [...(plan.areas ?? []), a] });
    setSelected({ type: 'area', id: a.id });
    setTab('room');
  }
  function patchArea(aid: string, patch: Partial<Area>) { editPlan({ areas: (plan.areas ?? []).map(a => (a.id === aid ? { ...a, ...patch } : a)) }); }
  function removeArea(aid: string) { editPlan({ areas: (plan.areas ?? []).filter(a => a.id !== aid) }); setSelected(null); }
  const rectOutline = (w: number, d: number): Pt[] => [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]];
  const lOutline = (w: number, d: number): Pt[] => [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, 0], [0, 0], [0, d / 2], [-w / 2, d / 2]];

  async function saveLayout() {
    if (!drafts) return;
    if (outside.length) { toast(`Move or remove the ${outside.length} object(s) outside the room or in a wall first.`, 'error'); return; }
    setBusy(true);
    try {
      const original = objects.data ?? [];
      const planChanged = planDraft !== null && JSON.stringify(cleanPlan(planDraft)) !== JSON.stringify(cleanPlan(savedPlan));
      // Room shapes and catalogue furniture need the room_plans migration: check before writing anything.
      if (planChanged || drafts.some(d => d.kind === 'item')) {
        const probe = await sb().from('rooms').select('plan').eq('id', room!.id).limit(1);
        if (probe.error) throw new Error(probe.error.message);
      }
      if (planChanged) {
        const cp = cleanPlan(planDraft!), b = cp.outline ? boundsOf(outlineOf(cp, 0, 0)) : null;
        ok(await sb().from('rooms').update({ plan: cp, ...(b ? { width_m: b.w, depth_m: b.d } : {}) }).eq('id', room!.id).select('id').single());
      }
      const removed = original.filter(o => !drafts.some(d => d.id === o.id)).map(o => o.id);
      const toRow = (d: Draft) => ({ org_id: room!.org_id, room_id: room!.id, kind: d.kind, label: d.label, x: d.x, y: d.y, z: d.z, rotation_y: d.rotation_y, width_m: d.width_m, depth_m: d.depth_m, height_m: d.height_m, props: d.props });
      const created = drafts.filter(d => d.isNew).map(toRow);
      const changed = drafts.filter(d => !d.isNew && JSON.stringify(d) !== JSON.stringify(original.find(o => o.id === d.id)));
      // add and change first, delete last: a failed save never loses objects
      if (created.length) ok(await sb().from('room_objects').insert(created));
      for (const c of changed) ok(await sb().from('room_objects').update(toRow(c)).eq('id', c.id));
      if (removed.length) ok(await sb().from('room_objects').delete().in('id', removed));
      objects.reload();
      if (planChanged) await ws.reload(['rooms']);
      endLayout();
      toast(`Layout saved (${created.length} added, ${changed.length} changed, ${removed.length} removed${planChanged ? ', room shape and areas updated' : ''})`, 'success');
    } catch (e) { toastError(explainSaveError(e)); } finally { setBusy(false); }
  }

  const unplaced = devices.filter(d => !d.placed);
  const counts = { total: devices.length, online: devices.filter(d => d.connection === 'online').length };
  const planObjects: PlanObject[] = shownObjects.map(o => {
    const l = asLayout(o as Draft);
    return { id: o.id, kind: o.kind, label: o.label || OBJECT_DEFAULTS[o.kind].label, x: l.x, z: l.z, rot: l.rotation_y, w: Number(l.width_m), d: Number(l.depth_m),
      mount: onWall(l) ? 'wall' : l.mount ?? 'floor', equipment: !['door', 'window', 'pillar', 'item'].includes(o.kind), risk: live.risk[o.id] };
  });
  const area = polygonArea(outline);
  const outside = layout ? drafts.filter(o => !fitsInside(asLayout(o), dims) || inPartition(asLayout(o), dims)) : [];
  function refitAll(room = dims, quiet = false) {
    const r = refit((drafts ?? []).map(asLayout), room);
    if (quiet && !r.moved.length && !r.stuck.length) return;
    setDrafts(ds => ds!.map(o => { const n = r.objs.find(x => x.id === o.id); return n && r.moved.includes(o.id) ? { ...o, x: n.x, y: n.y, z: n.z, rotation_y: n.rotation_y } : o; }));
    toast(r.stuck.length ? `${r.moved.length} moved. There is no room left for ${r.stuck.length}.` : `${r.moved.length} object${r.moved.length === 1 ? '' : 's'} moved back into the room.`, r.stuck.length ? 'error' : 'success');
  }
  const floorKey = (plan.floor ?? 'raised-floor') as FloorKey;

  return (
    <>
      <TopBar crumbs={[<Link to="/infrastructure">Rooms</Link>, room.name]}>
        {ws.canEdit && mode === 'view' && <>
          <button className="btn sm" disabled={!objects.data} data-tour="photo-build" onClick={() => setPhotoSession(true)} aria-label="Build from photos" title="Build from photos"><Icon name="camera" size={14} /><span className="hide-mobile">Build from photos</span></button>
          <button className="btn sm" data-tour="edit-layout" disabled={!objects.data} onClick={startLayout}><Icon name="layers" size={14} />{mobile ? 'Build' : 'Edit layout'}</button>
          <button className="btn sm ghost" onClick={() => setEditRoom(true)} aria-label="Room settings"><Icon name="edit" size={14} /></button>
        </>}
      </TopBar>
      <div className={`page ${layout ? 'building' : ''}`}>
        <div className="grid cols-main">
          <div style={{ minWidth: 0 }}>
            {layout && (
              <div className="row wrap plan-bar">
                <div className="seg" role="group" aria-label="View">
                  {(mobile ? ['2d', '3d'] as const : ['2d', 'split', '3d'] as const).map(v => <button key={v} className={view === v ? 'on' : ''} onClick={() => setView(v)}>{v === '2d' ? '2D plan' : v === '3d' ? '3D' : '2D + 3D'}</button>)}
                </div>
                {view !== '3d' && <>
                  <div className="seg" role="group" aria-label="Plan tool">
                    {([['select', 'Select'], ['rect-area', 'Area: rectangle'], ['draw-area', 'Area: draw'], ['draw-room', 'Room: draw']] as [PlanTool, string][]).map(([t, l]) =>
                      <button key={t} className={tool === t ? 'on' : ''} onClick={() => { setTool(t); if (t !== 'select') setSelected(null); }}>{l}</button>)}
                  </div>
                  <button className="btn sm" onClick={() => setFitKey(k => k + 1)}><Icon name="zoom" size={14} />Fit</button>
                </>}
              </div>
            )}
            <div ref={stage} className={`room-stage ${layout ? `view-${view}` : ''}`}>
              {layout && view !== '3d' && (
                <PlanEditor outline={outline} areas={plan.areas ?? []} objects={planObjects} selected={selected?.type === 'device' ? null : selected as PlanSel}
                  devices={sceneDevices.filter(d => d.placed).map(d => ({ id: d.id, x: d.x, z: d.z, status: d.status }))}
                  tool={tool} editable={ws.canEdit} fitKey={fitKey}
                  onSelect={s => { setSelected(s); if (s?.type === 'area' || s?.type === 'room') setTab('room'); }}
                  onOutline={setOutline} onAreas={areas => editPlan({ areas })} onNewArea={addArea} onToolDone={() => setTool('select')}
                  validateMove={validateMove} onObjectMoved={onObjectMoved} onDrop={dropAt} />
              )}
              <div className={`scene-wrap ${mode === 'layout' ? 'editing' : ''}`} ref={host} style={layout && view === '2d' ? { display: 'none' } : undefined}
                onDragOver={e => { if (mode === 'layout' && (e.dataTransfer.types.includes('application/x-echo-object') || e.dataTransfer.types.includes('application/x-echo-item'))) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } }}
                onDrop={e => { if (mode !== 'layout') return; e.preventDefault(); const p = scene.current?.floorPointAt(e.clientX, e.clientY); if (p) dropAt(e.dataTransfer, p.x, p.z); }}>
                <div className="scene-toolbar">
                  <button className="btn sm" onClick={() => scene.current?.frameCamera()}><Icon name="zoom" size={14} />Reset view</button>
                  <button className="btn sm" onClick={() => setLowPower(v => !v)} title="Lower resolution, no shadows, no animation">{lowPower ? 'Low-power' : 'High quality'}</button>
                </div>
                {mode === 'place' && <div className="scene-hint">{placing?.hit ? `x ${placing.hit.x} · z ${placing.hit.z} · height ${placing.hit.y} m. Click again to adjust.` : 'Click the floor or the top of an object to position the device'}</div>}
                {mode === 'layout' && view === '3d' && <div className="scene-hint">{mobile ? 'Drag an object to move it' : selDraft ? <>Drag <strong>{selDraft.label}</strong> to move it · <kbd>R</kbd> rotate · <kbd>Del</kbd> remove · arrows nudge</> : 'Drag an item from the library onto the floor, or drag objects to move them. Red means the spot is taken.'}</div>}
                <div className="scene-legend hide-mobile">
                  {(['normal', 'warning', 'critical', 'offline'] as const).map(s => <span key={s} className="row"><span className={`dot ${s}`} />{s[0].toUpperCase() + s.slice(1)}</span>)}
                </div>
              </div>
            </div>
            <div className="row wrap small faint" style={{ marginTop: 8 }}>
              <span>{plan.outline?.length ? `${area.toFixed(1)} m² · ${size.w} × ${size.d} m overall` : `${Number(room.width_m)} × ${Number(room.depth_m)} m`} · ceiling {Number(room.height_m)} m{plan.size?.from === 'photos' && ` · size estimated from photos${plan.size.err ? `, ± ${plan.size.err.toFixed(1)} m` : ''}`}</span>·
              <span>{counts.total} devices, {counts.online} online</span>·
              <span>Topic segment <code>{room.slug}</code></span>
              <span className="hide-mobile">· {layout && view !== '3d' ? 'Plan: drag the background to pan, scroll to zoom' : 'Drag to rotate, right-drag or two fingers to pan, scroll or pinch to zoom'}</span>
            </div>
          </div>

          <div className="stack">
            {mode === 'place' && placing && (
              <section className="panel">
                <div className="panel-head"><h2>Place {ws.devices.find(d => d.id === placing.deviceId)?.name}</h2></div>
                <div className="panel-body stack">
                  {placing.hit ? (
                    <div className="form-grid">
                      <label className="field"><span>Height above floor (m)</span><input className="input" type="number" step="0.05" min="0" max={Number(room.height_m)} value={placing.hit.y}
                        onChange={e => setPlacing(p => p && p.hit ? { ...p, hit: { ...p.hit, y: Math.max(0, Math.min(Number(room.height_m), Number(e.target.value) || 0)) } } : p)} /></label>
                      <label className="field"><span>Rotation (°)</span><input className="input" type="number" step="15" value={Math.round((placing.rotation * 180) / Math.PI)}
                        onChange={e => setPlacing(p => p && { ...p, rotation: ((Number(e.target.value) || 0) * Math.PI) / 180 })} /></label>
                    </div>
                  ) : <p className="muted small" style={{ margin: 0 }}>Click inside the room to choose a position.</p>}
                  <div className="btn-row">
                    <button className="btn primary" disabled={!placing.hit || busy} onClick={savePlacement}>{busy && <span className="spinner" />}Save position</button>
                    <button className="btn" onClick={() => { setPlacing(null); setMode('view'); }}>Cancel</button>
                  </div>
                </div>
              </section>
            )}

            {layout && (
              <section className="panel build-panel" ref={buildPanel}>
                <div className="panel-head">
                  <div className="seg" role="tablist">
                    <button role="tab" aria-selected={tab === 'library'} className={tab === 'library' ? 'on' : ''} onClick={() => setTab('library')}>Library</button>
                    <button role="tab" aria-selected={tab === 'room'} className={tab === 'room' ? 'on' : ''} onClick={() => setTab('room')}>Room & areas</button>
                  </div>
                  <span className="faint small">{drafts.length} objects</span>
                </div>
                <div className="panel-body stack">
                  {selDraft && (
                    <div className="stack sel-box">
                      <div className="row" style={{ justifyContent: 'space-between' }}><span className="row" style={{ gap: 7, minWidth: 0 }}><ObjectIcon o={selDraft} /><strong className="ellipsis">{selDraft.label || OBJECT_DEFAULTS[selDraft.kind].label}</strong></span><span className="badge outline">{selDraft.kind === 'item' ? 'furniture' : selDraft.kind}</span></div>
                      <label className="field"><span>Label</span><input className="input" maxLength={80} value={selDraft.label ?? ''} onChange={e => setDrafts(ds => ds!.map(o => (o.id === selDraft.id ? { ...o, label: e.target.value } : o)))} /></label>
                      <div className="form-grid">
                        {([['width_m', 'Width (m)'], ['depth_m', 'Depth (m)'], ['height_m', 'Height (m)'], ['y', 'Raised by (m)']] as const).map(([k, label]) => (
                          <label key={k} className="field"><span>{label}</span>
                            <input className="input" type="number" step="0.05" min={k === 'y' ? 0 : 0.05} value={Number(selDraft[k] ?? 0)} onChange={e => tryUpdate(selDraft.id, { [k]: Math.max(k === 'y' ? 0 : 0.05, Number(e.target.value) || 0) })} /></label>
                        ))}
                      </div>
                      {!onWall(asLayout(selDraft)) && <label className="field"><span>Turned by {Math.round(Number(selDraft.rotation_y) * 180 / Math.PI)}°</span>
                        <input type="range" min={0} max={345} step={15} value={Math.round(Number(selDraft.rotation_y) * 180 / Math.PI)} onChange={e => setAngle(selDraft.id, Number(e.target.value))} /></label>}
                      {Number(selDraft.props?.est) > 0 && <div className="notice small"><Icon name="camera" /><span style={{ flex: 1 }}>Position estimated from photos, ± {Number(selDraft.props.est).toFixed(1)} m.</span><button className="btn sm" onClick={() => setDrafts(ds => ds!.map(o => (o.id === selDraft.id ? { ...o, props: checked(o.props) } : o)))}>It is right</button></div>}
                      <div className="faint small">Position {Number(selDraft.x).toFixed(2)} m, {Number(selDraft.z).toFixed(2)} m{onWall(asLayout(selDraft)) ? ' · attached to the wall' : ''}</div>
                      <div className="btn-row">
                        {!onWall(asLayout(selDraft)) && <button className="btn sm" onClick={() => rotateSelected()}><Icon name="rotate" size={14} />Rotate 90°</button>}
                        <button className="btn sm" onClick={() => duplicateSelected(selDraft)}><Icon name="copy" size={14} />Duplicate</button>
                        <button className="btn sm danger" onClick={() => removeObject(selDraft.id)}><Icon name="trash" size={14} />Remove</button>
                      </div>
                    </div>
                  )}

                  {outside.length > 0 && <div className="notice warn small"><Icon name="alert" /><span>{outside.length} object{outside.length > 1 ? 's are' : ' is'} outside the room or in a wall: {outside.slice(0, 3).map(o => o.label || OBJECT_DEFAULTS[o.kind].label).join(', ')}{outside.length > 3 ? '…' : ''}. Move or remove {outside.length > 1 ? 'them' : 'it'} before saving.</span><button className="btn sm" onClick={() => refitAll()}>Fit into the room</button></div>}
                  {tab === 'library' && <>
                    <div className="faint small">{mobile ? 'Tap something to add it, then drag it into place on the plan.' : 'Drag onto the plan or the 3D view, or click to add at the first free spot.'}</div>
                    <Library onAddKind={k => addObject(k)} onAddItem={e => addItem(e)} />
                  </>}

                  {tab === 'room' && <>
                    {selArea ? (
                      <div className="stack sel-box">
                        <div className="row" style={{ justifyContent: 'space-between' }}><strong>Area</strong><span className="faint small">{polygonArea(selArea.pts).toFixed(1)} m²</span></div>
                        <label className="field"><span>Name</span><input className="input" maxLength={60} value={selArea.name} onChange={e => patchArea(selArea.id, { name: e.target.value })} /></label>
                        <div className="form-grid">
                          <label className="field"><span>Type</span><select className="input" value={selArea.type} onChange={e => patchArea(selArea.id, { type: e.target.value as AreaType })}>
                            {(Object.keys(AREA_TYPES) as AreaType[]).map(t => <option key={t} value={t}>{AREA_TYPES[t].name}</option>)}</select></label>
                          <label className="field"><span>Walls</span><select className="input" value={selArea.wall ?? ''} onChange={e => patchArea(selArea.id, { wall: (e.target.value || undefined) as WallStyle | undefined })}>
                            <option value="">As the type ({AREA_TYPES[selArea.type]?.wall ?? 'none'})</option>
                            {(['none', 'solid', 'glass', 'half'] as const).map(w => <option key={w} value={w}>{w === 'none' ? 'No walls' : w === 'half' ? 'Half height' : w[0].toUpperCase() + w.slice(1)}</option>)}</select></label>
                          <label className="field full"><span>Floor</span><select className="input" value={selArea.floor ?? ''} onChange={e => patchArea(selArea.id, { floor: (e.target.value || undefined) as FloorKey | undefined })}>
                            <option value="">As the type ({FLOOR_FINISHES[AREA_TYPES[selArea.type]?.floor ?? 'carpet-grey'].name})</option>
                            {(Object.keys(FLOOR_FINISHES) as FloorKey[]).map(f => <option key={f} value={f}>{FLOOR_FINISHES[f].name}</option>)}</select></label>
                        </div>
                        <div className="btn-row"><button className="btn sm danger" onClick={() => removeArea(selArea.id)}><Icon name="trash" size={14} />Delete area</button></div>
                        <div className="faint small">Drag the area to move it, its corners or edges to reshape it. <kbd>+</kbd> handles add a corner; {mobile ? 'tap' : 'click'} a corner to remove it.</div>
                      </div>
                    ) : selected?.type === 'room' ? (
                      <div className="notice small"><Icon name="edit" /><span>Drag the room's corners or walls on the plan. The + handles add a corner; {mobile ? 'tap' : 'click'} a corner to remove it.</span></div>
                    ) : null}

                    <div className="stack">
                      <h3 className="sub-h">Room shape</h3>
                      <ShapePresets w={size.w} d={size.d} onApply={pts => { setOutline(pts); refitAll({ ...dims, outline: pts }, true); setSelected({ type: 'room', id: 'room' }); setFitKey(k => k + 1); }} rect={rectOutline} l={lOutline} />
                      <div className="btn-row">
                        <button className="btn sm" onClick={() => { setView(v => (v === '3d' ? 'split' : v)); setTool('draw-room'); setSelected(null); }}>Draw the outline</button>
                        <button className="btn sm" onClick={() => { setView(v => (v === '3d' ? 'split' : v)); setTool('select'); setSelected({ type: 'room', id: 'room' }); }}>Edit corners</button>
                      </div>
                      <label className="field"><span>Floor finish</span><select className="input" value={floorKey} onChange={e => editPlan({ floor: e.target.value as FloorKey })}>
                        {(Object.keys(FLOOR_FINISHES) as FloorKey[]).map(f => <option key={f} value={f}>{FLOOR_FINISHES[f].name}</option>)}</select></label>
                      <div className="faint small">{area.toFixed(1)} m² · {outline.length} corners · ceiling {Number(room.height_m)} m (change it in room settings)</div>
                    </div>

                    <div className="stack">
                      <div className="row" style={{ justifyContent: 'space-between' }}><h3 className="sub-h">Areas</h3>
                        <div className="btn-row">
                          <button className="btn sm" onClick={() => { setView(v => (v === '3d' ? 'split' : v)); setTool('rect-area'); setSelected(null); }}><Icon name="plus" size={14} />Rectangle</button>
                          <button className="btn sm" onClick={() => { setView(v => (v === '3d' ? 'split' : v)); setTool('draw-area'); setSelected(null); }}><Icon name="plus" size={14} />Draw</button>
                        </div>
                      </div>
                      {(plan.areas ?? []).length === 0 ? <div className="faint small">Split the room into named areas (hot aisle, cold aisle, desks, storage…). Areas can have their own floor and solid, glass or half walls.</div> : (
                        <ul className="list area-list">
                          {(plan.areas ?? []).map(a => (
                            <li key={a.id} className={`clickable ${selected?.type === 'area' && selected.id === a.id ? 'active' : ''}`} onClick={() => setSelected({ type: 'area', id: a.id })}>
                              <span className="area-dot" style={{ background: areaAccent(a.type) }} />
                              <span className="ellipsis" style={{ flex: 1 }}>{a.name}</span>
                              <span className="faint small">{AREA_TYPES[a.type]?.name} · {polygonArea(a.pts).toFixed(1)} m²</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </>}

                  <div className="btn-row hide-mobile" style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                    <button className="btn primary" disabled={busy} onClick={saveLayout}>{busy && <span className="spinner" />}Save layout</button>
                    <button className="btn" onClick={discard}>Discard</button>
                  </div>
                </div>
              </section>
            )}

            {mode === 'view' && selDevice && <DevicePanel device={selDevice} onPlace={ws.canEdit ? () => startPlacing(selDevice) : undefined} onUnplace={ws.canEdit ? () => unplace(selDevice) : undefined} />}
            {mode === 'view' && selObject && !selDevice && (
              <section className="panel"><div className="panel-head"><h2 className="row" style={{ gap: 7 }}><ObjectIcon o={selObject} />{selObject.label || OBJECT_DEFAULTS[selObject.kind].label}</h2>{live.risk[selObject.id] && <Status value={live.risk[selObject.id]} label="At risk" />}<span className="badge outline">{selObject.kind === 'item' ? 'furniture' : selObject.kind}</span></div>
                <div className="panel-body small muted">Position x {Number(selObject.x)} m, z {Number(selObject.z)} m. {ws.canEdit && 'Use "Edit layout" to move or remove it.'}</div></section>
            )}

            {mode === 'view' && ws.canEdit && objects.data?.length === 0 && <div className="notice"><Icon name="spark" /><div className="stack" style={{ flex: 1, gap: 10 }}><span>This room is empty. Take a photo of each wall and it is laid out for you, or place everything yourself.</span><div className="btn-row"><button className="btn sm" onClick={() => setPhotoSession(true)}><Icon name="camera" size={14} />Build from photos</button><button className="btn sm" onClick={startLayout}><Icon name="layers" size={14} />Build it myself</button></div></div></div>}
            {mode === 'view' && (
              <section className="panel">
                <div className="panel-head"><h2>Devices in this room</h2>{ws.canEdit && <button className="btn sm" onClick={() => setAssign(true)}><Icon name="plus" size={14} />Assign</button>}</div>
                <div className="panel-body flush">
                  {devices.length === 0 ? <Empty title="No devices here yet">Register a device in this room, or assign an existing one.</Empty> : (
                    <ul className="list">
                      {devices.map(d => (
                        <li key={d.id} className="clickable" onClick={() => { setSelected({ type: 'device', id: d.id }); if (d.placed) scene.current?.focus(Number(d.pos_x), Number(d.pos_z)); }}>
                          <span className={`dot ${deviceStatus(d)}`} style={{ marginTop: 6 }} />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div className="ellipsis" style={{ fontWeight: 500 }}>{d.name}</div>
                            <div className="faint small">{d.placed ? 'Placed' : 'Not placed yet'} · seen {timeAgo(d.last_seen_at)}</div>
                          </div>
                          {!d.placed && ws.canEdit && <button className="btn sm" onClick={e => { e.stopPropagation(); startPlacing(d); }}><Icon name="pin" size={14} />Place</button>}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </section>
            )}
            {mode === 'view' && <RoomAccess roomId={room.id} />}
            {mode === 'view' && unplaced.length > 0 && ws.canEdit && <div className="notice"><Icon name="pin" />{unplaced.length} device{unplaced.length > 1 ? 's are' : ' is'} not placed in 3D yet.</div>}
            {objects.error && <ErrorBox error={objects.error} retry={objects.reload} />}
            {objects.loading && !objects.data && <Loading />}
          </div>
        </div>
      </div>

      {layout && (
        <div className="build-dock" role="toolbar" aria-label="Build">
          {selDraft ? (
            <div className="dock-sel">
              <strong className="ellipsis">{selDraft.label || OBJECT_DEFAULTS[selDraft.kind].label}</strong>
              {!onWall(asLayout(selDraft)) && <button className="btn" onClick={() => rotateSelected()} aria-label="Rotate 90°"><Icon name="rotate" size={17} /></button>}
              <button className="btn" onClick={() => duplicateSelected(selDraft)} aria-label="Duplicate"><Icon name="copy" size={17} /></button>
              <button className="btn" onClick={() => show(buildPanel)} aria-label="Size and name"><Icon name="edit" size={17} /></button>
              <button className="btn danger" onClick={() => removeObject(selDraft.id)} aria-label="Remove"><Icon name="trash" size={17} /></button>
            </div>
          ) : selArea ? (
            <div className="dock-sel">
              <strong className="ellipsis">{selArea.name}</strong>
              <button className="btn" onClick={() => show(buildPanel)} aria-label="Name, floor and walls"><Icon name="edit" size={17} /></button>
              <button className="btn danger" onClick={() => removeArea(selArea.id)} aria-label="Delete area"><Icon name="trash" size={17} /></button>
            </div>
          ) : null}
          <div className="dock-main">
            <button className="btn" onClick={discard}>Discard</button>
            <button className="btn" onClick={() => { setSelected(null); setTab('library'); show(buildPanel); }}><Icon name="plus" size={16} />Add</button>
            <button className="btn primary" disabled={busy} onClick={saveLayout}>{busy && <span className="spinner" />}Save</button>
          </div>
        </div>
      )}
      {askDiscard && <Confirm title="Discard your changes?" danger confirmLabel="Discard" message="The room goes back to how it was last saved." onConfirm={async () => { setAskDiscard(false); endLayout(); }} onClose={() => setAskDiscard(false)} />}
      {editRoom && <RoomForm room={room} onClose={() => { setEditRoom(false); objects.reload(); }} onDelete={() => { setEditRoom(false); setConfirmDelete(true); }} />}
      {confirmDelete && <Confirm title={`Delete ${room.name}?`} danger confirmLabel="Delete room" requireText={room.name}
        message={<>The room and its layout will be deleted. Its {devices.length} device(s) are kept, unassigned, with their history. Their MQTT topics keep working until you move them to another room.</>}
        onConfirm={async () => { ok(await sb().from('rooms').delete().eq('id', room.id)); await ws.reload(['rooms', 'devices']); nav('/infrastructure'); }}
        onClose={() => setConfirmDelete(false)} />}
      {photoSession && <PhotoSession roomId={room.id} dims={dims} sizeFrom={plan.size} existing={(objects.data ?? []).map(o => asLayout(o as Draft))} onBuild={buildFromPhotos} onClose={() => setPhotoSession(false)} />}
      {assign && <AssignDevice room={room} onClose={() => setAssign(false)} />}
    </>
  );
}

function ShapePresets({ w, d, onApply, rect, l }: { w: number; d: number; onApply: (pts: Pt[]) => void; rect: (w: number, d: number) => Pt[]; l: (w: number, d: number) => Pt[] }) {
  const [sw, setW] = useState(w), [sd, setD] = useState(d);
  useEffect(() => { setW(w); setD(d); }, [w, d]);
  const okSize = sw >= 2 && sd >= 2 && sw <= 200 && sd <= 200;
  return (
    <div className="row wrap" style={{ gap: 6 }}>
      <input className="input" style={{ width: 74 }} type="number" min={2} max={200} step={0.5} value={sw} onChange={e => setW(Number(e.target.value))} aria-label="Width (m)" />
      <span className="faint">×</span>
      <input className="input" style={{ width: 74 }} type="number" min={2} max={200} step={0.5} value={sd} onChange={e => setD(Number(e.target.value))} aria-label="Depth (m)" />
      <span className="faint small">m</span>
      <button className="btn sm" disabled={!okSize} onClick={() => onApply(rect(sw, sd))}>Rectangle</button>
      <button className="btn sm" disabled={!okSize} onClick={() => onApply(l(sw, sd))}>L-shape</button>
    </div>
  );
}

/** Without the note that its position is only an estimate: someone has checked it now. */
const checked = (p: RoomObject['props']) => { const { est: _est, ...rest } = p ?? {}; return rest as RoomObject['props']; };
/** After something was removed: what stood on it drops down. */
function settled(ds: Draft[], room: RoomDims): Draft[] {
  const m = settle(ds.map(asLayout), room);
  return m.size ? ds.map(o => (m.has(o.id) ? { ...o, ...m.get(o.id)! } : o)) : ds;
}
/** The list with one object changed, and what stands on it moved along. */
function withLoad(ds: Draft[], before: Draft, after: Draft): Draft[] {
  const load = carried(asLayout(before), asLayout(after), ds.map(asLayout));
  return ds.map(o => (o.id === before.id ? after : load.has(o.id) ? { ...o, ...load.get(o.id)! } : o));
}

/** Saving fails with a database error when the room_plans migration has not been applied yet: say what to do. */
function explainSaveError(e: unknown): unknown {
  const m = e instanceof Error ? e.message : String(e);
  if (/'plan' column|column "plan"|column rooms\.plan|room_objects_kind_check|room_objects_item_ref/i.test(m))
    return new Error(`The database needs the room-plan update first: run ${MIGRATION} in the Supabase SQL editor, then save again. (${m})`);
  return e;
}

const labelOf = (o?: Draft) => (o ? o.label || OBJECT_DEFAULTS[o.kind].label : 'another object');

function ObjectIcon({ o }: { o: { kind: ObjectKind; props: RoomObject['props'] } }) {
  if (o.kind !== 'item') return <AssetIcon kind={o.kind} />;
  const e = catalogEntry(String(o.props?.item ?? ''));
  return <MaterialIcon name={e ? materialIcon(e) : 'box'} size={18} />;
}

function DevicePanel({ device, onPlace, onUnplace }: { device: Device; onPlace?: () => void; onUnplace?: () => void }) {
  const ws = useWorkspace();
  useNow(15_000);
  const sensors = ws.sensors.filter(s => s.device_id === device.id && s.enabled);
  const alerts = ws.incidents.filter(i => i.device_id === device.id);
  return (
    <section className="panel">
      <div className="panel-head"><h2 className="ellipsis">{device.name}</h2><Status value={deviceStatus(device)} /></div>
      <div className="panel-body stack">
        <dl className="kv">
          <dt>Device ID</dt><dd className="mono small">{device.id}</dd>
          <dt>Connection</dt><dd>{device.connection === 'online' ? 'Online' : device.connection === 'offline' ? 'Offline' : 'Never connected'} · last seen {timeAgo(device.last_seen_at)}</dd>
          <dt>MQTT topics</dt><dd><span className="topic">{device.topic_base}/…</span></dd>
        </dl>
        {sensors.length > 0 && (
          <div className="metric-grid" style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius)', overflow: 'hidden' }}>
            {sensors.map(s => (
              <div key={s.id} className="metric-tile" style={{ padding: '10px 12px' }}>
                <div className="faint small row"><span className={`dot ${s.severity}`} />{metricLabel(s.metric)}</div>
                <div style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{formatValue(s.metric, s.last_value)}</div>
                <div className="faint" style={{ fontSize: 11 }}>{timeAgo(s.last_at)}</div>
              </div>
            ))}
          </div>
        )}
        {alerts.length > 0 && <div className="stack" style={{ gap: 6 }}>{alerts.map(a => <Link key={a.id} to="/incidents" className="notice crit small" style={{ textDecoration: 'none' }}><Icon name="alert" size={14} />{a.title}</Link>)}</div>}
        <div className="btn-row">
          <Link to={`/devices/${device.id}`} className="btn sm">Open device</Link>
          {onPlace && <button className="btn sm" onClick={onPlace}><Icon name="pin" size={14} />{device.placed ? 'Move' : 'Place'}</button>}
          {onUnplace && device.placed && <button className="btn sm ghost" onClick={onUnplace}>Remove from 3D</button>}
        </div>
      </div>
    </section>
  );
}

function AssignDevice({ room, onClose }: { room: Room; onClose: () => void }) {
  const ws = useWorkspace();
  const candidates = ws.devices.filter(d => d.room_id !== room.id);
  const [deviceId, setDeviceId] = useState(candidates[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const d = candidates.find(x => x.id === deviceId);
  return (
    <Modal title={`Assign a device to ${room.name}`} onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" disabled={!d || busy} onClick={async () => {
        setBusy(true);
        try { await api(`/api/devices/${deviceId}`, { method: 'PATCH', body: { roomId: room.id } }); await ws.reload(['devices']); toast('Device moved. Its MQTT topic was updated.', 'success'); onClose(); }
        catch (e) { toastError(e); } finally { setBusy(false); }
      }}>{busy && <span className="spinner" />}Move device</button>
    </>}>
      {candidates.length === 0 ? <p className="muted">All devices are already in this room. Register new devices from the Devices page.</p> : (
        <div className="stack">
          <label className="field"><span>Device</span><select className="input" value={deviceId} onChange={e => setDeviceId(e.target.value)}>
            {candidates.map(c => <option key={c.id} value={c.id}>{c.name} ({ws.rooms.find(r => r.id === c.room_id)?.name ?? 'unassigned'})</option>)}
          </select></label>
          {d && <div className="notice small"><Icon name="wifi" />Topic changes from <code>{d.topic_base}</code> to <code>{d.topic_base.split('/').slice(0, 2).join('/')}/{room.slug}/{d.slug}</code>. History is kept. The device is told the new topic over MQTT; the old topic stays accepted for 7 days.</div>}
        </div>
      )}
    </Modal>
  );
}
