/**
 * Room plan: the shape drawn in the 2D editor, and the named areas inside it (pure, unit-tested).
 * Coordinates are metres from the room centre: x = width axis, z = depth axis (same as the 3D scene).
 * Area types and floor finishes follow the artifact "Office Designer & Seating Planner".
 */
export type Pt = [number, number];
export type WallStyle = 'solid' | 'glass' | 'half' | 'none';
export interface Area { id: string; name: string; type: AreaType; pts: Pt[]; wall?: WallStyle; floor?: FloorKey }
export interface RoomPlan { v?: 1; outline?: Pt[]; floor?: FloorKey; areas?: Area[];
  /** Where the room's size comes from: worked out from photos (± err metres), or measured by someone. */
  size?: { from: 'photos' | 'measured'; err?: number } }

export type FloorKey = keyof typeof FLOOR_FINISHES;
export const FLOOR_FINISHES = {
  'raised-floor': { name: 'Raised floor tiles (60 cm)', kind: 'raised', color: '#1d1e23' },
  'carpet-grey': { name: 'Carpet tile, grey', kind: 'carpet', color: '#a9acae' },
  'carpet-blue': { name: 'Carpet tile, blue', kind: 'carpet', color: '#8695a6' },
  'carpet-green': { name: 'Carpet tile, sage', kind: 'carpet', color: '#94a48e' },
  'carpet-sand': { name: 'Carpet tile, sand', kind: 'carpet', color: '#cfc2a8' },
  'carpet-plum': { name: 'Carpet tile, plum', kind: 'carpet', color: '#a58ea3' },
  oak: { name: 'Oak planks', kind: 'planks', color: '#bf9f76' },
  walnut: { name: 'Walnut planks', kind: 'planks', color: '#8d6646' },
  ash: { name: 'Pale ash planks', kind: 'planks', color: '#e3d3b6' },
  concrete: { name: 'Polished concrete', kind: 'concrete', color: '#b3b2ae' },
  terrazzo: { name: 'Terrazzo', kind: 'terrazzo', color: '#c2bbb0' },
  tile: { name: 'White tile', kind: 'tile', color: '#eeede9' },
  'tile-dark': { name: 'Slate tile', kind: 'tile', color: '#737a80' },
  cork: { name: 'Cork', kind: 'cork', color: '#b38d62' },
  rubber: { name: 'Gym rubber', kind: 'rubber', color: '#4a4e53' }
} as const;

export type AreaType = keyof typeof AREA_TYPES;
export const AREA_TYPES = {
  open: { name: 'Open office', floor: 'carpet-grey', tint: '#f3f1ea', wall: 'none', accent: '#c9a43e' },
  meeting: { name: 'Meeting room', floor: 'carpet-blue', tint: '#dfe9f5', wall: 'glass', accent: '#3b82f6' },
  focus: { name: 'Focus room', floor: 'carpet-green', tint: '#e2efe2', wall: 'solid', accent: '#22a06b' },
  office: { name: 'Private office', floor: 'oak', tint: '#f3e9d8', wall: 'solid', accent: '#b7791f' },
  kitchen: { name: 'Kitchen & café', floor: 'terrazzo', tint: '#fbeedd', wall: 'none', accent: '#e07b39' },
  lounge: { name: 'Lounge', floor: 'oak', tint: '#f6e7df', wall: 'none', accent: '#d0587e' },
  reception: { name: 'Reception', floor: 'concrete', tint: '#eee9f5', wall: 'none', accent: '#8b5cf6' },
  corridor: { name: 'Circulation', floor: 'concrete', tint: '#ededeb', wall: 'none', accent: '#7c8593' },
  it: { name: 'Server & IT', floor: 'tile-dark', tint: '#dde3e8', wall: 'solid', accent: '#0ea5e9' },
  storage: { name: 'Storage & print', floor: 'concrete', tint: '#e9e7e2', wall: 'solid', accent: '#8d7b68' },
  lab: { name: 'Lab & workshop', floor: 'concrete', tint: '#e6ecf0', wall: 'solid', accent: '#14b8a6' },
  wellness: { name: 'Wellness room', floor: 'cork', tint: '#e3f1ec', wall: 'solid', accent: '#10b981' },
  restroom: { name: 'Restrooms', floor: 'tile', tint: '#e4eef2', wall: 'solid', accent: '#06b6d4' },
  zone: { name: 'Zone (no walls)', floor: 'raised-floor', tint: '#f5c542', wall: 'none', accent: '#f5c542' }
} as const satisfies Record<string, { name: string; floor: FloorKey; tint: string; wall: WallStyle; accent: string }>;

/** Outline / label colour of an area type. */
export const areaAccent = (type: string): string => AREA_TYPES[type as AreaType]?.accent ?? '#f5c542';
export const areaWall = (a: Area): WallStyle => a.wall ?? AREA_TYPES[a.type]?.wall ?? 'none';
export const areaFloor = (a: Area): FloorKey => a.floor ?? AREA_TYPES[a.type]?.floor ?? 'carpet-grey';

/** The room outline: the drawn polygon, or the width x depth rectangle. Always counter-clockwise in (x, z). */
export function outlineOf(plan: RoomPlan | null | undefined, w: number, d: number): Pt[] {
  const o = plan?.outline;
  const pts: Pt[] = o && o.length >= 3 ? o.map(p => [Number(p[0]), Number(p[1])] as Pt) : [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]];
  return signedArea(pts) < 0 ? pts.slice().reverse() : pts;
}
/** Width and depth stored on the room: the smallest centred rectangle holding the outline (min 2 m). */
export function boundsOf(pts: Pt[]): { w: number; d: number } {
  const mx = Math.max(...pts.map(p => Math.abs(p[0]))), mz = Math.max(...pts.map(p => Math.abs(p[1])));
  return { w: Math.max(2, Math.ceil(mx * 2 * 20) / 20), d: Math.max(2, Math.ceil(mz * 2 * 20) / 20) };
}

export function signedArea(pts: Pt[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) { const [x0, z0] = pts[i], [x1, z1] = pts[(i + 1) % pts.length]; a += x0 * z1 - x1 * z0; }
  return a / 2;
}
export const polygonArea = (pts: Pt[]) => Math.abs(signedArea(pts));
export function centroid(pts: Pt[]): Pt {
  const a = signedArea(pts);
  if (Math.abs(a) < 1e-9) return [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
  let cx = 0, cz = 0;
  for (let i = 0; i < pts.length; i++) { const [x0, z0] = pts[i], [x1, z1] = pts[(i + 1) % pts.length]; const f = x0 * z1 - x1 * z0; cx += (x0 + x1) * f; cz += (z0 + z1) * f; }
  return [cx / (6 * a), cz / (6 * a)];
}
/** Point in polygon (even-odd); points on an edge (within tol) count as inside. */
export function inside(p: Pt, pts: Pt[], tol = 1e-6): boolean {
  let c = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, zi] = pts[i], [xj, zj] = pts[j];
    if (segDist(p, pts[j], pts[i]).d <= tol) return true;
    if ((zi > p[1]) !== (zj > p[1]) && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}
/** Distance from p to segment ab, the closest point and its position t (0..1) along ab. */
export function segDist(p: Pt, a: Pt, b: Pt): { d: number; q: Pt; t: number } {
  const dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz;
  const t = L2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / L2)) : 0;
  const q: Pt = [a[0] + dx * t, a[1] + dz * t];
  return { d: Math.hypot(p[0] - q[0], p[1] - q[1]), q, t };
}

export interface Wall {
  a: Pt; b: Pt; len: number;
  /** unit direction a -> b, and the unit normal pointing into the room (for the outline) or to the area's inside */
  ux: number; uz: number; nx: number; nz: number;
  style: WallStyle; outer: boolean; areaId?: string;
}
function edgesOf(pts: Pt[], style: WallStyle, outer: boolean, areaId?: string): Wall[] {
  const ccw = signedArea(pts) > 0, out: Wall[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.05) continue;
    const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
    // for a counter-clockwise polygon in (x, z) the inside is to the left of each edge
    const nx = ccw ? -uz : uz, nz = ccw ? ux : -ux;
    out.push({ a, b, len, ux, uz, nx, nz, style, outer, areaId });
  }
  return out;
}
/** All walls of a plan: the room outline (always solid) plus the edges of walled areas. */
export function wallsOf(outline: Pt[], areas: Area[] = []): Wall[] {
  const walls = edgesOf(outline, 'solid', true);
  for (const a of areas) { const s = areaWall(a); if (s !== 'none' && a.pts.length >= 3) walls.push(...edgesOf(a.pts, s, false, a.id)); }
  return walls;
}

/** Corner offset of a polygon by dist along the outward normals (miter joins, capped), for the base slab. */
export function offsetPolygon(pts: Pt[], dist: number): Pt[] {
  const ccw = signedArea(pts) > 0, n = pts.length, out: Pt[] = [];
  const normal = (a: Pt, b: Pt): Pt => { const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz) || 1; return ccw ? [dz / L, -dx / L] : [-dz / L, dx / L]; }; // outward
  for (let i = 0; i < n; i++) {
    const p = pts[i], n0 = normal(pts[(i - 1 + n) % n], p), n1 = normal(p, pts[(i + 1) % n]);
    let mx = n0[0] + n1[0], mz = n0[1] + n1[1];
    const ml = Math.hypot(mx, mz) || 1; mx /= ml; mz /= ml;
    const cos = mx * n1[0] + mz * n1[1];
    const k = dist / Math.max(0.35, cos);
    out.push([p[0] + mx * k, p[1] + mz * k]);
  }
  return out;
}

export const snapTo = (v: number, step = 0.05) => Math.round(v / step) * step;
export const newId = (prefix = 'a') => `${prefix}${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-3)}`;
/** Plans saved by this app, cleaned for storage (rounded to 1 cm, at most 64 corners, 50 areas). */
export function cleanPlan(p: RoomPlan): RoomPlan {
  const r = (v: number) => Math.round(v * 100) / 100;
  const pts = (a: Pt[]) => a.slice(0, 64).map(q => [r(q[0]), r(q[1])] as Pt);
  const out: RoomPlan = { v: 1 };
  if (p.outline && p.outline.length >= 3) out.outline = pts(p.outline);
  if (p.floor) out.floor = p.floor;
  if (p.size?.from === 'photos' || p.size?.from === 'measured') out.size = { from: p.size.from, ...(p.size.from === 'photos' && Number(p.size.err) > 0 ? { err: r(Number(p.size.err)) } : {}) };
  if (p.areas?.length) out.areas = p.areas.filter(a => a.pts.length >= 3).slice(0, 50).map(a => ({ id: a.id, name: a.name.slice(0, 60), type: a.type, pts: pts(a.pts), ...(a.wall ? { wall: a.wall } : {}), ...(a.floor ? { floor: a.floor } : {}) }));
  return out;
}
