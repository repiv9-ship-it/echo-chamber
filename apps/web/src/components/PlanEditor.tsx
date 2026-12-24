import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { areaAccent, AREA_TYPES, centroid, offsetPolygon, polygonArea, snapTo, type Area, type Pt } from '../lib/plan';
import { Icon } from './icons';

/**
 * Top-down 2D plan of a room (SVG, metres). The 3D view is built from the same data, so every change shows in both.
 *  - select tool: drag objects, drag an area to move it, drag corners / edges of the selected room or area,
 *    drag a "+" midpoint to add a corner, double-click a corner to remove it;
 *  - draw tools: click corners (close on the first point, double-click or Enter), or drag a rectangle;
 *  - background drag pans, wheel zooms, items from the library can be dropped anywhere;
 *  - touch: two fingers zoom and pan, targets are finger-sized, and buttons replace the keyboard and the double-click.
 */
export interface PlanObject { id: string; kind: string; label: string; x: number; z: number; rot: number; w: number; d: number; mount?: string; equipment: boolean; risk?: 'warning' | 'critical' }
export interface PlanDevice { id: string; x: number; z: number; status: string }
export type PlanSel = { type: 'object' | 'area' | 'room'; id: string } | null;
export type PlanTool = 'select' | 'draw-room' | 'rect-room' | 'draw-area' | 'rect-area';
type Target = 'room' | string; // 'room' or an area id

interface Props {
  outline: Pt[]; areas: Area[]; objects: PlanObject[]; devices?: PlanDevice[];
  selected: PlanSel; tool: PlanTool; editable: boolean;
  onSelect: (sel: PlanSel) => void;
  onOutline: (pts: Pt[]) => void;
  onAreas: (areas: Area[]) => void;
  onNewArea: (pts: Pt[]) => void;
  onToolDone: () => void;
  validateMove: (id: string, x: number, z: number) => { x: number; z: number; rotation: number; ok: boolean };
  onObjectMoved: (id: string, x: number, z: number, rotation: number) => void;
  onDrop: (dt: DataTransfer, x: number, z: number) => void;
  /** Bumped by the parent to re-fit the view. */
  fitKey?: number;
}

type Act =
  | { t: 'pan'; sx: number; sy: number; cx: number; cz: number; moved: boolean }
  | { t: 'obj'; id: string; dx: number; dz: number; last: { x: number; z: number; rotation: number } | null; moved: boolean }
  | { t: 'vertex'; target: Target; i: number; moved: boolean }
  | { t: 'edge'; target: Target; i: number; start: Pt; orig: Pt[] }
  | { t: 'area'; id: string; start: Pt; orig: Pt[] }
  | { t: 'rect'; target: 'room' | 'area'; start: Pt; cur: Pt }
  | { t: 'pinch'; d0: number; k0: number; wx: number; wz: number };

const GRID = 0.05;                // snap step (m)
const ALIGN = 0.15;               // pull to the x / z of neighbouring corners within this distance
const SLOP = 6;                   // a finger moves this much (px) before a tap becomes a drag
const DOOR_KINDS = new Set(['door', 'window']);

export function PlanEditor(p: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ W: 600, H: 400 });
  const [view, setView] = useState({ cx: 0, cz: 0, k: 50 });
  const [preview, setPreview] = useState<{ outline?: Pt[]; areas?: Area[]; obj?: { id: string; x: number; z: number; rotation: number; ok: boolean } }>({});
  const [draw, setDraw] = useState<Pt[]>([]);
  const [hover, setHover] = useState<Pt | null>(null);
  const act = useRef<Act | null>(null);
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const down = useRef<{ x: number; y: number; drew: boolean; dragging: boolean }>({ x: 0, y: 0, drew: false, dragging: false });
  const [corner, setCorner] = useState<{ t: Target; i: number } | null>(null);      // tapped corner, for "Remove corner"
  const [touch, setTouch] = useState(() => window.matchMedia('(pointer: coarse)').matches);
  const [rect, setRect] = useState<{ a: Pt; b: Pt } | null>(null);

  const outline = preview.outline ?? p.outline;
  const areas = preview.areas ?? p.areas;
  const { W, H } = size, { cx, cz, k } = view;
  const drawing = p.tool === 'draw-room' || p.tool === 'draw-area';
  useEffect(() => setCorner(null), [p.selected?.id, p.tool]);

  // ---------------------------------------------------------------- view
  useEffect(() => {
    const el = wrap.current!;
    const ro = new ResizeObserver(() => setSize({ W: el.clientWidth || 600, H: el.clientHeight || 400 }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const fit = useCallback(() => {
    const pts = [...p.outline, ...p.areas.flatMap(a => a.pts)];
    if (!pts.length) return;
    const xs = pts.map(q => q[0]), zs = pts.map(q => q[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
    const el = wrap.current, w = el?.clientWidth || W, h = el?.clientHeight || H;
    setView({ cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, k: Math.max(8, Math.min((w - 84) / (x1 - x0), (h - 84) / (z1 - z0))) });
  }, [p.outline, p.areas, W, H]);
  const fitted = useRef(false);
  useEffect(() => { if (W > 0 && !fitted.current) { fitted.current = true; fit(); } }, [W, fit]);
  useEffect(() => { if (p.fitKey) fit(); }, [p.fitKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = svg.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
      setView(v => {
        const wx = (px - W / 2) / v.k + v.cx, wz = (py - H / 2) / v.k + v.cz;
        const nk = Math.max(6, Math.min(600, v.k * Math.exp(-e.deltaY * 0.0015)));
        return { k: nk, cx: wx - (px - W / 2) / nk, cz: wz - (py - H / 2) / nk };
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [W, H]);

  const toWorld = (e: { clientX: number; clientY: number }): Pt => {
    const r = svg.current!.getBoundingClientRect();
    return [(e.clientX - r.left - W / 2) / k + cx, (e.clientY - r.top - H / 2) / k + cz];
  };
  const snapPt = (q: Pt, refs: Pt[] = []): Pt => {
    let x = snapTo(q[0], GRID), z = snapTo(q[1], GRID);
    for (const r of refs) { if (Math.abs(r[0] - q[0]) < ALIGN) x = r[0]; if (Math.abs(r[1] - q[1]) < ALIGN) z = r[1]; }
    return [Math.round(x * 100) / 100, Math.round(z * 100) / 100];
  };
  const polyOf = (t: Target, src = { outline, areas }) => (t === 'room' ? src.outline : src.areas.find(a => a.id === t)?.pts ?? []);
  const withPoly = (t: Target, pts: Pt[]) => (t === 'room' ? { outline: pts } : { areas: areas.map(a => (a.id === t ? { ...a, pts } : a)) });

  // ---------------------------------------------------------------- drawing tools
  const finishDraw = (pts: Pt[]) => {
    setDraw([]); setHover(null);
    if (pts.length >= 3 && polygonArea(pts) >= 0.25) {
      if (p.tool === 'draw-room' || p.tool === 'rect-room') p.onOutline(pts); else p.onNewArea(pts);
    }
    p.onToolDone();
  };
  useEffect(() => {
    if (!drawing && draw.length) { setDraw([]); setHover(null); }
    if (p.tool === 'select') return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest('input, textarea, select')) return;
      if (e.key === 'Escape') { setDraw([]); setRect(null); act.current = null; p.onToolDone(); }
      else if (drawing && e.key === 'Enter') finishDraw(draw);
      else if (drawing && e.key === 'Backspace') { e.preventDefault(); setDraw(d => d.slice(0, -1)); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ---------------------------------------------------------------- pointer
  function onDown(e: React.PointerEvent) {
    const finger = e.pointerType === 'touch';
    if (finger !== touch) setTouch(finger);
    if (finger) {
      if (e.isPrimary) fingers.current.clear();         // a lift the browser never reported must not count as a finger
      fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (fingers.current.size === 2) { startPinch(e); return; }
      if (fingers.current.size > 2) return;
    }
    down.current = { x: e.clientX, y: e.clientY, drew: false, dragging: !finger };
    if (e.button === 1 || (e.button === 0 && e.altKey)) { startPan(e); return; }
    if (e.button !== 0) return;
    const q = toWorld(e);
    if (!p.editable) { startPan(e); return; }
    if (drawing) {
      const first = draw[0];
      if (first && draw.length >= 3 && Math.hypot(first[0] - q[0], first[1] - q[1]) * k < (finger ? 24 : 12)) { finishDraw(draw); return; }
      const last = draw[draw.length - 1];
      setDraw(d => [...d, snapPt(q, [last, first].filter(Boolean) as Pt[])]);
      down.current.drew = true;
      return;
    }
    if (p.tool === 'rect-room' || p.tool === 'rect-area') {
      const s = snapPt(q);
      act.current = { t: 'rect', target: p.tool === 'rect-room' ? 'room' : 'area', start: s, cur: s };
      setRect({ a: s, b: s });
      capture(e);
      return;
    }
    const h = (e.target as Element).closest('[data-h]')?.getAttribute('data-h') ?? '';
    const [kind, a1, a2] = h.split('|');
    if (kind === 'vertex') { act.current = { t: 'vertex', target: a1, i: Number(a2), moved: false }; capture(e); return; }
    if (kind === 'mid') {
      const t = a1, i = Number(a2), pts = polyOf(t).slice();
      pts.splice(i + 1, 0, snapPt(q));
      setPreview(withPoly(t, pts));
      act.current = { t: 'vertex', target: t, i: i + 1, moved: true };
      capture(e);
      return;
    }
    if (kind === 'edge') { act.current = { t: 'edge', target: a1, i: Number(a2), start: q, orig: polyOf(a1).slice() }; capture(e); return; }
    if (kind === 'obj') {
      const o = p.objects.find(x => x.id === a1);
      if (!o) return;
      if (p.selected?.type !== 'object' || p.selected.id !== o.id) p.onSelect({ type: 'object', id: o.id });
      act.current = { t: 'obj', id: o.id, dx: o.x - q[0], dz: o.z - q[1], last: null, moved: false };
      capture(e);
      return;
    }
    if (kind === 'area') {
      if (p.selected?.type !== 'area' || p.selected.id !== a1) p.onSelect({ type: 'area', id: a1 });
      act.current = { t: 'area', id: a1, start: q, orig: polyOf(a1).slice() };
      capture(e);
      return;
    }
    if (kind === 'wall') { p.onSelect({ type: 'room', id: 'room' }); return; }
    if (p.selected) p.onSelect(null);
    startPan(e);
  }
  /** Second finger down: whatever the first one started is dropped, and both together zoom and pan. */
  function startPinch(e: React.PointerEvent) {
    if (down.current.drew) { setDraw(d => d.slice(0, -1)); down.current.drew = false; }
    setPreview({}); setRect(null); setHover(null);
    const [a, b] = [...fingers.current.values()], [wx, wz] = toWorld({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 });
    act.current = { t: 'pinch', d0: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)), k0: k, wx, wz };
    capture(e);
  }
  function startPan(e: React.PointerEvent) { act.current = { t: 'pan', sx: e.clientX, sy: e.clientY, cx, cz, moved: false }; capture(e); }
  function capture(e: React.PointerEvent) { svg.current?.setPointerCapture(e.pointerId); }

  function onMove(e: React.PointerEvent) {
    const q = toWorld(e), a = act.current;
    if (fingers.current.has(e.pointerId)) fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (a?.t === 'pinch') {
      const [f, g] = [...fingers.current.values()];
      if (!f || !g) return;
      const r = svg.current!.getBoundingClientRect(), mx = (f.x + g.x) / 2 - r.left - W / 2, my = (f.y + g.y) / 2 - r.top - H / 2;
      const nk = Math.max(6, Math.min(600, a.k0 * Math.hypot(f.x - g.x, f.y - g.y) / a.d0));
      setView({ k: nk, cx: a.wx - mx / nk, cz: a.wz - my / nk });
      return;
    }
    if (a && !down.current.dragging) {
      if (Math.hypot(e.clientX - down.current.x, e.clientY - down.current.y) < SLOP) return;
      down.current.dragging = true;
    }
    if (!a) { if (drawing) setHover(q); return; }
    switch (a.t) {
      case 'pan': a.moved = true; setView(v => ({ ...v, cx: a.cx - (e.clientX - a.sx) / v.k, cz: a.cz - (e.clientY - a.sy) / v.k })); break;
      case 'obj': {
        const r = p.validateMove(a.id, q[0] + a.dx, q[1] + a.dz);
        a.moved = true;
        if (r.ok) a.last = r;
        setPreview({ obj: { id: a.id, ...r } });
        break;
      }
      case 'vertex': {
        const pts = polyOf(a.target).slice(), n = pts.length;
        pts[a.i] = snapPt(q, [pts[(a.i - 1 + n) % n], pts[(a.i + 1) % n]]);
        a.moved = true;
        setPreview(withPoly(a.target, pts));
        break;
      }
      case 'edge': {
        const pts = a.orig.slice(), n = pts.length, i0 = a.i, i1 = (a.i + 1) % n;
        const ex = pts[i1][0] - pts[i0][0], ez = pts[i1][1] - pts[i0][1], L = Math.hypot(ex, ez) || 1;
        const nx = -ez / L, nz = ex / L;
        const dd = snapTo((q[0] - a.start[0]) * nx + (q[1] - a.start[1]) * nz, GRID);
        pts[i0] = [Math.round((pts[i0][0] + nx * dd) * 100) / 100, Math.round((pts[i0][1] + nz * dd) * 100) / 100];
        pts[i1] = [Math.round((pts[i1][0] + nx * dd) * 100) / 100, Math.round((pts[i1][1] + nz * dd) * 100) / 100];
        setPreview(withPoly(a.target, pts));
        break;
      }
      case 'area': {
        const dx = snapTo(q[0] - a.start[0], GRID), dz = snapTo(q[1] - a.start[1], GRID);
        setPreview(withPoly(a.id, a.orig.map(([x, z]) => [Math.round((x + dx) * 100) / 100, Math.round((z + dz) * 100) / 100] as Pt)));
        break;
      }
      case 'rect': a.cur = snapPt(q); setRect({ a: a.start, b: a.cur }); break;
    }
  }
  function onUp(e: React.PointerEvent) {
    const a = act.current;
    fingers.current.delete(e.pointerId);
    if (e.pointerType === 'touch') setHover(null);
    act.current = null;
    try { svg.current?.releasePointerCapture(e.pointerId); } catch { /* not captured */ }
    if (!a || a.t === 'pinch') return;
    if (a.t === 'vertex' && !a.moved) { setCorner({ t: a.target, i: a.i }); return; }
    if (a.t === 'obj') { if (a.moved) { if (a.last) p.onObjectMoved(a.id, a.last.x, a.last.z, a.last.rotation); else p.onObjectMoved(a.id, NaN, NaN, NaN); } setPreview({}); return; }
    if (a.t === 'rect') {
      setRect(null);
      const [x0, x1] = [Math.min(a.start[0], a.cur[0]), Math.max(a.start[0], a.cur[0])], [z0, z1] = [Math.min(a.start[1], a.cur[1]), Math.max(a.start[1], a.cur[1])];
      if (x1 - x0 >= 0.3 && z1 - z0 >= 0.3) finishDraw([[x0, z0], [x1, z0], [x1, z1], [x0, z1]]);
      return;
    }
    if (a.t === 'vertex' || a.t === 'edge' || a.t === 'area') {
      const t = a.t === 'area' ? a.id : a.target;
      if (preview.outline && t === 'room') p.onOutline(preview.outline);
      else if (preview.areas) p.onAreas(preview.areas);
      setPreview({});
    }
  }
  function onDouble(e: React.MouseEvent) {
    if (drawing) { finishDraw(draw); return; }
    const h = (e.target as Element).closest('[data-h]')?.getAttribute('data-h') ?? '';
    const [kind, t, i] = h.split('|');
    if (kind === 'vertex') removeCorner(t, Number(i));
  }
  function removeCorner(t: Target, i: number) {
    const pts = polyOf(t).slice();
    setCorner(null);
    if (pts.length <= 3 || !pts[i]) return;
    pts.splice(i, 1);
    if (t === 'room') p.onOutline(pts); else p.onAreas(areas.map(a => (a.id === t ? { ...a, pts } : a)));
  }

  // ---------------------------------------------------------------- render
  const px = (v: number) => v / k;                    // screen pixels -> metres
  const S = (q: Pt): [number, number] => [(q[0] - cx) * k + W / 2, (q[1] - cz) * k + H / 2];   // metres -> screen
  const grid = useMemo(() => {
    const x0 = cx - W / 2 / k, x1 = cx + W / 2 / k, z0 = cz - H / 2 / k, z1 = cz + H / 2 / k;
    const step = k < 14 ? 2 : k < 30 ? 1 : 0.5;
    const lines: { d: string; major: boolean }[] = [];
    for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) lines.push({ d: `M${x} ${z0}V${z1}`, major: Math.abs(x % 1) < 1e-6 && Math.round(x) % (step >= 1 ? 5 : 1) === 0 });
    for (let z = Math.ceil(z0 / step) * step; z <= z1; z += step) lines.push({ d: `M${x0} ${z}H${x1}`, major: Math.abs(z % 1) < 1e-6 && Math.round(z) % (step >= 1 ? 5 : 1) === 0 });
    return lines;
  }, [cx, cz, k, W, H]);
  const path = (pts: Pt[]) => pts.map((q, i) => `${i ? 'L' : 'M'}${q[0]} ${q[1]}`).join('') + 'Z';
  const sel = p.selected;
  const handlesFor: Target | null = !p.editable || drawing ? null : sel?.type === 'room' ? 'room' : sel?.type === 'area' ? sel.id : null;

  return (
    <div ref={wrap} className={`plan-editor tool-${p.tool}`}
      onDragOver={e => { if (p.editable && (e.dataTransfer.types.includes('application/x-echo-object') || e.dataTransfer.types.includes('application/x-echo-item'))) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } }}
      onDrop={e => { if (!p.editable) return; e.preventDefault(); const q = toWorld(e); p.onDrop(e.dataTransfer, q[0], q[1]); }}>
      <svg ref={svg} width={W} height={H} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onDoubleClick={onDouble}
        onPointerLeave={() => setHover(null)} role="img" aria-label="Room floor plan">
        <g transform={`translate(${W / 2 - cx * k} ${H / 2 - cz * k}) scale(${k})`}>
          {grid.map((l, i) => <path key={i} d={l.d} className={l.major ? 'pg-major' : 'pg'} vectorEffect="non-scaling-stroke" />)}

          {/* room: floor, then the walls drawn outside the outline */}
          <path d={path(outline)} className="p-floor" data-h="floor" />
          <path d={path(offsetPolygon(outline, 0.07))} className={`p-wall ${sel?.type === 'room' ? 'sel' : ''}`} strokeWidth={0.14} data-h="wall" />

          {touch && <path d={path(offsetPolygon(outline, 0.07))} className="p-hit" strokeWidth={px(24)} data-h="wall" />}

          {areas.map(a => {
            const col = areaAccent(a.type), wall = a.wall ?? AREA_TYPES[a.type]?.wall ?? 'none', isSel = sel?.type === 'area' && sel.id === a.id;
            return (
              <g key={a.id}>
                <path d={path(a.pts)} data-h={`area|${a.id}`} style={{ fill: col, fillOpacity: isSel ? 0.2 : 0.1, stroke: col }}
                  className={`p-area w-${wall} ${isSel ? 'sel' : ''}`} strokeWidth={wall === 'none' ? px(1.5) : wall === 'half' ? 0.06 : 0.1} strokeDasharray={wall === 'none' ? `${px(6)} ${px(4)}` : wall === 'glass' ? `${px(10)} ${px(3)}` : undefined} />
              </g>
            );
          })}

          {/* small things get a finger-sized target, below the real shapes so a neighbour is never covered */}
          {touch && p.objects.filter(o => Math.min(o.w, o.d) * k < 36).map(o => {
            const w = Math.max(o.w, px(36)), d = Math.max(o.d, px(36));
            return <rect key={`h${o.id}`} transform={`translate(${o.x} ${o.z}) rotate(${(-o.rot * 180) / Math.PI})`} x={-w / 2} y={-d / 2} width={w} height={d} fill="transparent" data-h={`obj|${o.id}`} />;
          })}
          {p.objects.map(o => {
            const pv = preview.obj?.id === o.id ? preview.obj : null;
            const x = pv ? pv.x : o.x, z = pv ? pv.z : o.z, rot = pv ? pv.rotation : o.rot;
            const isSel = sel?.type === 'object' && sel.id === o.id;
            const cls = `p-obj k-${o.kind} ${o.equipment ? 'equip' : ''} m-${o.mount ?? 'floor'} ${o.risk ? `risk-${o.risk}` : ''} ${isSel ? 'sel' : ''} ${pv && !pv.ok ? 'bad' : ''}`;
            return (
              <g key={o.id} transform={`translate(${x} ${z}) rotate(${(-rot * 180) / Math.PI})`} data-h={`obj|${o.id}`} className={cls}>
                <rect x={-o.w / 2} y={-o.d / 2} width={o.w} height={o.d} rx={Math.min(0.03, o.w / 6)} vectorEffect="non-scaling-stroke" />
                {o.kind === 'door' && <path d={`M${-o.w / 2} ${o.d / 2}L${-o.w / 2} ${o.d / 2 + o.w}A${o.w} ${o.w} 0 0 0 ${o.w / 2} ${o.d / 2}`} className="p-swing" vectorEffect="non-scaling-stroke" />}
                {!DOOR_KINDS.has(o.kind) && o.w * k > 14 && <path d={`M${-o.w * 0.3} ${o.d / 2}H${o.w * 0.3}`} className="p-front" vectorEffect="non-scaling-stroke" />}
              </g>
            );
          })}

          {(p.devices ?? []).map(dv => <circle key={dv.id} cx={dv.x} cy={dv.z} r={px(4.5)} className={`p-device ${dv.status}`} vectorEffect="non-scaling-stroke" />)}

          {handlesFor && (() => {
            const pts = polyOf(handlesFor);
            return (
              <g className="p-handles">
                {pts.map((q, i) => {
                  const r = pts[(i + 1) % pts.length];
                  return <path key={`e${i}`} d={`M${q[0]} ${q[1]}L${r[0]} ${r[1]}`} data-h={`edge|${handlesFor}|${i}`} className="p-edge" strokeWidth={px(touch ? 26 : 12)} />;
                })}
                {pts.map((q, i) => {
                  const r = pts[(i + 1) % pts.length];
                  if (Math.hypot(r[0] - q[0], r[1] - q[1]) * k < 36) return null;
                  return <g key={`m${i}`} data-h={`mid|${handlesFor}|${i}`} className="p-mid" transform={`translate(${(q[0] + r[0]) / 2} ${(q[1] + r[1]) / 2})`}>
                    {touch && <circle r={px(18)} className="p-pad" />}
                    <circle r={px(touch ? 9 : 7)} vectorEffect="non-scaling-stroke" /><path d={`M${-px(3.5)} 0H${px(3.5)}M0 ${-px(3.5)}V${px(3.5)}`} vectorEffect="non-scaling-stroke" />
                  </g>;
                })}
                {pts.map((q, i) => {
                  const s = touch ? 8 : 6, picked = corner?.t === handlesFor && corner.i === i;
                  return <g key={`v${i}`} data-h={`vertex|${handlesFor}|${i}`}>
                    {touch && <circle cx={q[0]} cy={q[1]} r={px(22)} className="p-pad" />}
                    <rect x={q[0] - px(s)} y={q[1] - px(s)} width={px(2 * s)} height={px(2 * s)} rx={px(2)} className={`p-vertex ${picked ? 'picked' : ''}`} vectorEffect="non-scaling-stroke" />
                  </g>;
                })}
              </g>
            );
          })()}

          {drawing && draw.length > 0 && (
            <g className="p-draw">
              <path d={draw.map((q, i) => `${i ? 'L' : 'M'}${q[0]} ${q[1]}`).join('') + (hover ? `L${snapPt(hover, [draw[draw.length - 1], draw[0]]).join(' ')}` : '')} vectorEffect="non-scaling-stroke" />
              {draw.map((q, i) => <circle key={i} cx={q[0]} cy={q[1]} r={px(i === 0 ? 6 : 4)} className={i === 0 ? 'first' : ''} vectorEffect="non-scaling-stroke" />)}
            </g>
          )}
          {rect && <rect className="p-rect" x={Math.min(rect.a[0], rect.b[0])} y={Math.min(rect.a[1], rect.b[1])} width={Math.abs(rect.b[0] - rect.a[0])} height={Math.abs(rect.b[1] - rect.a[1])} vectorEffect="non-scaling-stroke" />}
        </g>

        {/* Labels in screen pixels: text drawn at a metre-scaled font size renders blurred and squashed. */}
        <g className="p-texts">
          {areas.map(a => {
            const [x, y] = S(centroid(a.pts)), col = areaAccent(a.type);
            return <g key={a.id}>
              <text x={x} y={y - 7} className="p-area-label" fontSize={13} style={{ fill: col }}>{a.name}</text>
              <text x={x} y={y + 9} className="p-dim" fontSize={11}>{polygonArea(a.pts).toFixed(1)} m²</text>
            </g>;
          })}
          {outline.map((q, i) => {
            const r = outline[(i + 1) % outline.length], L = Math.hypot(r[0] - q[0], r[1] - q[1]);
            if (L * k < 56) return null;
            const ux = (r[0] - q[0]) / L, uz = (r[1] - q[1]) / L, off = 0.14 + px(16);
            // outward normal of a counter-clockwise outline (x right, z down on screen) is (uz, -ux)
            const [x, y] = S([(q[0] + r[0]) / 2 + uz * off, (q[1] + r[1]) / 2 - ux * off]);
            return <text key={i} x={x} y={y} className="p-dim" fontSize={11.5}>{L.toFixed(2)} m</text>;
          })}
          {p.objects.map(o => {
            if (DOOR_KINDS.has(o.kind)) return null;
            const pv = preview.obj?.id === o.id ? preview.obj : null;
            const c = Math.abs(Math.cos(o.rot)), sn = Math.abs(Math.sin(o.rot));
            const sw = (o.w * c + o.d * sn) * k, sh = (o.w * sn + o.d * c) * k;      // on-screen box
            if (sw < 44 || sh < 15) return null;
            const max = Math.floor(sw / 6.4), label = o.label.length > max ? o.label.slice(0, Math.max(3, max - 1)) + '…' : o.label;
            const [x, y] = S([pv ? pv.x : o.x, pv ? pv.z : o.z]);
            return <text key={o.id} x={x} y={y} className="p-obj-label" fontSize={Math.min(11.5, Math.max(9, sh * 0.32))}>{label}</text>;
          })}
          {rect && (() => { const [x, y] = S([Math.max(rect.a[0], rect.b[0]), Math.max(rect.a[1], rect.b[1])]); return <text className="p-dim strong" x={x} y={y + 14} fontSize={12}>{Math.abs(rect.b[0] - rect.a[0]).toFixed(2)} × {Math.abs(rect.b[1] - rect.a[1]).toFixed(2)} m</text>; })()}
        </g>
      </svg>
      <div className="plan-scale">{(k < 14 ? 2 : k < 30 ? 1 : 0.5)} m grid</div>
      {drawing && <div className="plan-actions">
        <button className="btn sm primary" disabled={draw.length < 3} onClick={() => finishDraw(draw)}><Icon name="check" size={14} />Finish</button>
        <button className="btn sm" disabled={!draw.length} onClick={() => setDraw(d => d.slice(0, -1))}>Undo corner</button>
        <button className="btn sm" onClick={() => { setDraw([]); p.onToolDone(); }}>Cancel</button>
      </div>}
      {corner && corner.t === handlesFor && polyOf(corner.t).length > 3 && <div className="plan-actions"><button className="btn sm" onClick={() => removeCorner(corner.t, corner.i)}><Icon name="trash" size={14} />Remove corner</button></div>}
      {drawing && <div className="scene-hint">{draw.length < 3 ? `${touch ? 'Tap' : 'Click'} to place corners` : touch ? 'Tap Finish, or the first corner, to close the shape' : 'Click the first corner, double-click or press Enter to finish'}{!touch && <> · <kbd>Backspace</kbd> undo · <kbd>Esc</kbd> cancel</>}</div>}
      {(p.tool === 'rect-room' || p.tool === 'rect-area') && <div className="scene-hint">Drag a rectangle{!touch && <> · <kbd>Esc</kbd> cancel</>}</div>}
    </div>
  );
}
