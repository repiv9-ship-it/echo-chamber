/**
 * Room layout rules for the drag-and-drop editor (pure, unit-tested):
 *  - every object has a floor footprint (its rotated rectangle) and a height range;
 *  - doors, windows and wall-mounted items snap to the nearest wall (room outline or a walled area) and face away from it;
 *  - a door also reserves its swing area, so nothing can be placed where it opens;
 *  - objects may not overlap (unless one stands on top of the other, e.g. a router on a desk), stand in a partition wall,
 *    or stick out of the room. Shapes are compared as they really stand, also when turned by any angle;
 *  - moved against something, an object slides along it; close to a wall or a neighbour, it moves flush against it;
 *  - nothing floats: things rest on the floor or on the furniture under them, "ceiling" items hang from the ceiling.
 */
import { areaWall, inside, outlineOf, segDist, wallsOf, type Area, type Pt, type Wall } from './plan';

export type LayoutKind = 'rack' | 'server' | 'network' | 'workstation' | 'desk' | 'door' | 'window' | 'cooling' | 'ups' | 'cabinet' | 'pillar' | 'item';
export type Mount = 'floor' | 'wall' | 'ceiling' | 'surface';
export interface LayoutObj {
  id: string; kind: LayoutKind; x: number; y: number; z: number; rotation_y: number; width_m: number | null; depth_m: number | null; height_m: number | null;
  /** how a catalogue item is mounted (default floor) */
  mount?: Mount;
  /** height of the top other items can stand on (desks, tables, counters) */
  surface?: number | null;
}
/** The room: its width x depth (centred), and optionally the drawn outline, areas and ceiling height. */
export interface RoomDims { w: number; d: number; h?: number; outline?: Pt[] | null; areas?: Area[] }
interface Rect { x0: number; x1: number; z0: number; z1: number }

export const WALL_KINDS = new Set<LayoutKind>(['door', 'window']);
export const onWall = (o: Pick<LayoutObj, 'kind' | 'mount'>) => WALL_KINDS.has(o.kind) || o.mount === 'wall';
const EPS = 0.005, PARTITION = 0.1, MAGNET = 0.08;
/** The heaviest equipment is not lifted onto shoulder height by dragging over it. */
const MAX_LIFT = 1.3;
const snap = (v: number) => Math.round(v * 20) / 20, mm = (v: number) => Math.round(v * 1000) / 1000;

const dims = (o: LayoutObj) => ({ w: Number(o.width_m ?? 0.5), d: Number(o.depth_m ?? 0.5), h: Number(o.height_m ?? 1) });
const roomOutline = (room: RoomDims) => outlineOf(room.outline ? { outline: room.outline } : null, room.w, room.d);

/** Axis-aligned footprint of the rotated rectangle. */
export function footprint(o: LayoutObj): Rect {
  const { w, d } = dims(o);
  const c = Math.abs(Math.cos(o.rotation_y)), s = Math.abs(Math.sin(o.rotation_y));
  const hx = (w * c + d * s) / 2, hz = (w * s + d * c) / 2;
  return { x0: o.x - hx, x1: o.x + hx, z0: o.z - hz, z1: o.z + hz };
}
/** The four corners of the rotated rectangle. */
export function corners(o: LayoutObj): Pt[] {
  const { w, d } = dims(o), c = Math.cos(o.rotation_y), s = Math.sin(o.rotation_y);
  return ([[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]] as Pt[]).map(([lx, lz]) => [o.x + lx * c + lz * s, o.z - lx * s + lz * c] as Pt);
}

/** Area a door leaf sweeps when it opens (a square of the door's width, on the side it faces). */
export function doorSwing(o: LayoutObj): Pt[] {
  const { w, d } = dims(o), nx = Math.sin(o.rotation_y), nz = Math.cos(o.rotation_y);
  return corners({ ...o, x: o.x + nx * (d / 2 + w / 2), z: o.z + nz * (d / 2 + w / 2), width_m: w, depth_m: w });
}

/**
 * How far two convex shapes overlap, and the shortest way to push `a` out of `b` (separating axis test).
 * null: they do not touch. slack > 0 also counts shapes closer together than that.
 */
export function overlap(a: Pt[], b: Pt[], slack = -EPS): { nx: number; nz: number; depth: number } | null {
  let best: { nx: number; nz: number; depth: number } | null = null;
  for (const shape of [a, b]) for (let i = 0; i < shape.length; i++) {
    const p = shape[i], q = shape[(i + 1) % shape.length], L = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (L < 1e-9) continue;
    const nx = (q[1] - p[1]) / L, nz = (p[0] - q[0]) / L;
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const c of a) { const v = c[0] * nx + c[1] * nz; a0 = Math.min(a0, v); a1 = Math.max(a1, v); }
    for (const c of b) { const v = c[0] * nx + c[1] * nz; b0 = Math.min(b0, v); b1 = Math.max(b1, v); }
    const up = b1 - a0, down = a1 - b0, depth = Math.min(up, down);
    if (depth <= -slack) return null;
    if (!best || depth < best.depth) best = up < down ? { nx, nz, depth } : { nx: -nx, nz: -nz, depth };
  }
  return best;
}
const vOverlap = (a: LayoutObj, b: LayoutObj) => a.y < b.y + dims(b).h - EPS && b.y < a.y + dims(a).h - EPS;
/** Height of the top other things can stand on; null for things with no usable top. */
const SOLID = new Set<LayoutKind>(['desk', 'workstation', 'cabinet', 'ups', 'cooling', 'rack']);
const topOf = (p: LayoutObj) => (p.surface != null ? p.y + Number(p.surface) : SOLID.has(p.kind) ? p.y + dims(p).h : null);
const small = (o: LayoutObj) => o.mount === 'surface' || o.kind === 'server' || o.kind === 'network';
/** a stands on b's top surface */
const standsOn = (a: LayoutObj, b: LayoutObj) => { const t = topOf(b); return small(a) && t !== null && Math.abs(a.y - t) < 0.011; };

/** Partition walls (the edges of walled areas) as solid shapes. Edges that run along the outer wall are part of it. */
function partitions(room: RoomDims): Pt[][] {
  if (!room.areas?.some(a => areaWall(a) !== 'none')) return [];
  const all = roomWalls(room), outer = all.filter(w => w.outer), h = PARTITION / 2;
  const onOuter = (p: Pt) => outer.some(w => segDist(p, w.a, w.b).d < 0.08);
  return all.filter(w => !w.outer && !(onOuter(w.a) && onOuter(w.b) && onOuter([(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2])))
    .map(w => [[w.a[0] + w.nx * h, w.a[1] + w.nz * h], [w.b[0] + w.nx * h, w.b[1] + w.nz * h], [w.b[0] - w.nx * h, w.b[1] - w.nz * h], [w.a[0] - w.nx * h, w.a[1] - w.nz * h]] as Pt[]);
}
const onFloor = (o: LayoutObj) => !onWall(o) && (o.mount ?? 'floor') === 'floor';
/** Does it stand in a partition wall? */
export function inPartition(o: LayoutObj, room: RoomDims) { return onFloor(o) && partitions(room).some(p => overlap(corners(o), p)); }

/** Every wall an object can be attached to: the room outline plus the edges of walled areas. */
export function roomWalls(room: RoomDims): Wall[] { return wallsOf(roomOutline(room), room.areas ?? []); }

/** Puts a door/window/wall item flush on the nearest wall, facing away from it, and keeps it within that wall. */
export function snapToWall(o: LayoutObj, room: RoomDims): LayoutObj {
  const { w, d } = dims(o), p: Pt = [o.x, o.z];
  let best: { wall: Wall; t: number; dist: number; side: number } | null = null;
  for (const wall of roomWalls(room)) {
    if (wall.len < w + 0.1) continue;
    const r = segDist(p, wall.a, wall.b);
    // outline walls: always the room side. Area walls: the side the pointer is on.
    const side = wall.outer ? 1 : ((p[0] - r.q[0]) * wall.nx + (p[1] - r.q[1]) * wall.nz >= 0 ? 1 : -1);
    if (!best || r.d < best.dist) best = { wall, t: r.t, dist: r.d, side };
  }
  if (!best) return o;
  const { wall, side } = best;
  const u = Math.min(wall.len - w / 2 - 0.05, Math.max(w / 2 + 0.05, best.t * wall.len));
  // outline walls stand outside the edge, so things sit against their inner face; area walls are thin partitions
  // centred on the edge: doors and windows sit in them, wall items hang on the chosen side.
  const inset = wall.outer ? d / 2 : WALL_KINDS.has(o.kind) ? 0 : 0.05 + d / 2;
  const nx = wall.nx * side, nz = wall.nz * side;
  const x = wall.a[0] + wall.ux * u + nx * inset, z = wall.a[1] + wall.uz * u + nz * inset;
  return { ...o, x: snap(x), z: snap(z), rotation_y: Math.round(Math.atan2(nx, nz) * 1e4) / 1e4 || 0 };
}

/** Keeps a floor object inside the room's bounding rectangle (the outline check is done by fitsInside). */
export function clampInside(o: LayoutObj, room: RoomDims): LayoutObj {
  const f = footprint(o);
  let { x, z } = o;
  if (f.x0 < -room.w / 2) x += -room.w / 2 - f.x0; if (f.x1 > room.w / 2) x -= f.x1 - room.w / 2;
  if (f.z0 < -room.d / 2) z += -room.d / 2 - f.z0; if (f.z1 > room.d / 2) z -= f.z1 - room.d / 2;
  return { ...o, x: snap(x), z: snap(z) };
}
/** Completely inside the room outline (wall items only need to be on a wall). */
export function fitsInside(o: LayoutObj, room: RoomDims): boolean {
  if (onWall(o)) return true;
  const pts = roomOutline(room), c = corners(o);
  if (!c.every(p => inside(p, pts, 0.02))) return false;
  // all corners can be inside while a corner of the room (L-shape) pokes into the middle
  return pts.length <= 4 || !pts.some(p => inside(p, c, 0) && c.every((q, i) => segDist(p, q, c[(i + 1) % c.length]).d > 0.02));
}

/** What an object must stay clear of: its own shape, and for doors also the space they open into. */
function hits(o: LayoutObj, p: LayoutObj): { nx: number; nz: number; depth: number } | null {
  const isWall = onWall(o), pWall = onWall(p);
  if (isWall && pWall) return vOverlap(o, p) ? overlap(corners(o), corners(p), 0.02) : null;
  if (isWall || pWall) {
    // a door's swing must stay clear; windows and wall items sit above furniture and block nothing on the floor
    const door = isWall ? o : p;
    if (door.kind !== 'door' || (isWall ? p : o).mount === 'ceiling') return null;
    return isWall ? overlap(doorSwing(o), corners(p)) ?? overlap(corners(o), corners(p)) : overlap(corners(o), doorSwing(p)) ?? overlap(corners(o), corners(p));
  }
  if (!vOverlap(o, p) || standsOn(o, p) || standsOn(p, o)) return null;
  return overlap(corners(o), corners(p));
}
/** The other object this one would collide with, if any. */
export function collision(o: LayoutObj, others: LayoutObj[]): LayoutObj | null {
  return others.find(p => p.id !== o.id && hits(o, p)) ?? null;
}

/** Height an object rests at: hanging from the ceiling, on what is under its middle, or on the floor. Wall items keep their height. */
export function restingHeight(o: LayoutObj, others: LayoutObj[], room: RoomDims): number {
  const max = Math.max(0, (room.h ?? 3) - dims(o).h);
  if (o.mount === 'ceiling') return mm(max);
  if (onWall(o)) return mm(Math.min(Math.max(0, o.y), max));
  if (!small(o)) return 0;
  let y = 0;
  for (const p of others) {
    const t = p.id === o.id || onWall(p) ? null : topOf(p);
    if (t !== null && t > y && (o.mount === 'surface' || t <= MAX_LIFT) && !small(p) && inside([o.x, o.z], corners(p))) y = t;
  }
  return mm(y);
}

/** Moves an object that is nearly touching a wall or a neighbour flush against it. */
function magnet(o: LayoutObj, others: LayoutObj[], room: RoomDims): LayoutObj {
  let { x, z } = o;
  const parts = partitions(room);
  for (const w of roomWalls(room)) {
    const at = corners({ ...o, x, z }), along = at.map(c => (c[0] - w.a[0]) * w.ux + (c[1] - w.a[1]) * w.uz);
    if (Math.max(...along) < 0.05 || Math.min(...along) > w.len - 0.05 || (!w.outer && !parts.length)) continue;
    const off = at.map(c => (c[0] - w.a[0]) * w.nx + (c[1] - w.a[1]) * w.nz), face = w.outer ? 0 : PARTITION / 2;
    const gap = Math.min(...off) - face, back = -Math.max(...off) - face;
    if (gap > 0 && gap < MAGNET) { x -= w.nx * gap; z -= w.nz * gap; }
    else if (!w.outer && back > 0 && back < MAGNET) { x += w.nx * back; z += w.nz * back; }
  }
  const c = Math.cos(o.rotation_y), s = Math.sin(o.rotation_y);
  for (const p of others) {
    if (p.id === o.id || !onFloor(p) || Math.abs(Math.sin(2 * (p.rotation_y - o.rotation_y))) > 0.02) continue;
    // both in the directions of the moving object
    const turned = Math.abs(Math.sin(p.rotation_y - o.rotation_y)) > 0.7, a = dims(o), b = dims(p), bw = turned ? b.d : b.w, bd = turned ? b.w : b.d;
    const dx = x - p.x, dz = z - p.z, u = dx * c - dz * s, v = dx * s + dz * c, gu = Math.abs(u) - (a.w + bw) / 2, gv = Math.abs(v) - (a.d + bd) / 2;
    let mu = 0, mv = 0;
    const line = (off: number, m: number, n: number) => { for (const e of [(n - m) / 2, (m - n) / 2]) if (Math.abs(off - e) < MAGNET * 0.75) return e - off; return 0; }; // edges in one line
    if (gu > -EPS && gu < MAGNET && gv < -0.05) { mu = -Math.sign(u) * gu; mv = line(v, a.d, bd); }
    else if (gv > -EPS && gv < MAGNET && gu < -0.05) { mv = -Math.sign(v) * gv; mu = line(u, a.w, bw); }
    else continue;
    x += mu * c + mv * s; z += -mu * s + mv * c;
    break;
  }
  return { ...o, x: mm(x), z: mm(z) };
}

/** Shortest push that gets a floor object back inside the outer walls: one wall at a time, the nearest first. */
function pushInside(o: LayoutObj, room: RoomDims): LayoutObj {
  let p = o;
  const outer = roomWalls(room).filter(w => w.outer);
  for (let i = 0; i < 4 && !fitsInside(p, room); i++) {
    let best: { w: Wall; deep: number } | null = null;
    const at = corners(p);
    for (const w of outer) {
      const along = at.map(c => (c[0] - w.a[0]) * w.ux + (c[1] - w.a[1]) * w.uz);
      if (Math.max(...along) < EPS || Math.min(...along) > w.len - EPS) continue;
      const deep = -Math.min(...at.map(c => (c[0] - w.a[0]) * w.nx + (c[1] - w.a[1]) * w.nz));
      if (deep > EPS / 2 && (!best || deep < best.deep)) best = { w, deep };
    }
    if (!best) break;
    p = { ...p, x: mm(p.x + best.w.nx * best.deep), z: mm(p.z + best.w.nz * best.deep) };
  }
  return p;
}

export interface Placement { obj: LayoutObj; ok: boolean; blockedBy: LayoutObj | null; outside?: boolean; wall?: boolean; tooTall?: boolean }
function check(o: LayoutObj, others: LayoutObj[], room: RoomDims): Placement {
  if (o.y + dims(o).h > (room.h ?? 3) + 0.011) return { obj: o, ok: false, blockedBy: null, tooTall: true };
  if (!fitsInside(o, room)) return { obj: o, ok: false, blockedBy: null, outside: true };
  if (inPartition(o, room)) return { obj: o, ok: false, blockedBy: null, wall: true };
  const blockedBy = collision(o, others);
  return { obj: o, ok: !blockedBy, blockedBy };
}

/**
 * Where an object ends up when dropped/dragged at (x, z): snapped, resting on something, checked for collisions.
 * slide: when that spot is taken, move the shortest way out of it, along whatever is in the way.
 */
export function resolvePlacement(o: LayoutObj, x: number, z: number, others: LayoutObj[], room: RoomDims, slide = false): Placement {
  const rest = (p: LayoutObj) => ({ ...p, y: restingHeight(p, others, room) });
  let next: LayoutObj = { ...o, x: snap(x), z: snap(z) };
  next = rest(onWall(o) ? snapToWall(next, room) : clampInside(next, room));
  if (onFloor(next)) next = magnet(next, others, room);
  const first = check(next, others, room);
  if (first.ok || !slide || onWall(o) || first.tooTall) return first;
  const parts = onFloor(o) ? partitions(room) : [];
  let p = next;
  for (let i = 0; i < 8; i++) {
    p = pushInside(p, room);
    const out = parts.map(w => overlap(corners(p), w)).find(Boolean) ?? others.map(q => (q.id === p.id ? null : hits(p, q))).find(Boolean);
    if (out) p = rest({ ...p, x: mm(p.x + out.nx * out.depth), z: mm(p.z + out.nz * out.depth) });
    const r = check(p, others, room);
    if (r.ok) return r;
  }
  return first;
}

/** Nearest free position to (x, z), searching outward in 10 cm rings; null if the room is full. */
export function findFreeSpot(o: LayoutObj, others: LayoutObj[], room: RoomDims, x = o.x, z = o.z): LayoutObj | null {
  const first = resolvePlacement(o, x, z, others, room, true);
  if (first.ok) return first.obj;
  const maxR = Math.max(room.w, room.d);
  for (let r = 0.1; r <= maxR; r += 0.1) {
    const steps = Math.max(8, Math.round((2 * Math.PI * r) / 0.1));
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const t = resolvePlacement(o, x + Math.cos(a) * r, z + Math.sin(a) * r, others, room);
      if (t.ok) return t.obj;
    }
  }
  return null;
}

/** What stands on `host` (monitors on a desk...) goes along when the host moves or turns: new places by id. */
export function carried(before: LayoutObj, after: LayoutObj, all: LayoutObj[]): Map<string, { x: number; z: number; rotation_y: number }> {
  const out = new Map<string, { x: number; z: number; rotation_y: number }>();
  const at = topOf(before);
  if (at === null) return out;
  const c = Math.cos(before.rotation_y), s = Math.sin(before.rotation_y), c2 = Math.cos(after.rotation_y), s2 = Math.sin(after.rotation_y);
  for (const o of all) {
    if (o.id === before.id || o.y < 0.05 || Math.abs(o.y - at) > 0.06) continue;
    const dx = o.x - before.x, dz = o.z - before.z, lx = dx * c - dz * s, lz = dx * s + dz * c;
    if (Math.abs(lx) > Number(before.width_m) / 2 || Math.abs(lz) > Number(before.depth_m) / 2) continue;
    out.set(o.id, { x: after.x + lx * c2 + lz * s2, z: after.z - lx * s2 + lz * c2, rotation_y: o.rotation_y + after.rotation_y - before.rotation_y });
  }
  return out;
}

/** Things whose support is gone (the desk was removed or moved away) drop onto what is under them now. New places by id. */
export function settle(all: LayoutObj[], room: RoomDims): Map<string, { x: number; y: number; z: number }> {
  const out = new Map<string, { x: number; y: number; z: number }>();
  let now = all;
  for (const o of all) {
    if (onWall(o) || o.mount === 'ceiling') continue;
    const y = restingHeight(o, now, room);
    if (Math.abs(y - o.y) < 0.02) continue;
    const down = { ...o, y }, spot = check(down, now, room).ok ? down : findFreeSpot(down, now, room);
    if (!spot) continue;
    out.set(o.id, { x: spot.x, y: spot.y, z: spot.z });
    now = now.map(p => (p.id === o.id ? spot : p));
  }
  return out;
}

/**
 * After the room changed size or shape: wall items go back onto a wall, and what is now outside or in a wall moves to the
 * nearest free place, with what stands on it. Everything else stays. stuck: there is no room left for these.
 */
export function refit(all: LayoutObj[], room: RoomDims): { objs: LayoutObj[]; moved: string[]; stuck: string[] } {
  const stuck: string[] = [];
  let now = all.map(o => (o.mount === 'ceiling' ? { ...o, y: restingHeight(o, [], room) } : o));
  const put = (before: LayoutObj, after: LayoutObj) => { const load = carried(before, after, now); now = now.map(o => (o.id === before.id ? after : load.has(o.id) ? { ...o, ...load.get(o.id)! } : o)); };
  const wall = now.filter(onWall), done: LayoutObj[] = [];
  for (const o of wall) {
    const at = { ...snapToWall(o, room), y: restingHeight(o, [], room) }, still = Math.hypot(at.x - o.x, at.z - o.z) < 0.03;
    const spot = still ? { ...o, y: at.y } : findFreeSpot(o, done, room);
    if (!spot) { stuck.push(o.id); continue; }
    done.push(spot); put(o, spot);
  }
  const floor = now.filter(o => !onWall(o) && !(small(o) && o.y > 0.02)).sort((a, b) => dims(b).w * dims(b).d - dims(a).w * dims(a).d);
  const bad = floor.filter(o => !fitsInside(o, room) || inPartition(o, room) || done.some(d => hits(o, d)) || o.y + dims(o).h > (room.h ?? 3) + 0.011);
  for (const o of bad) {
    const rest = now.filter(p => p.id !== o.id && !bad.slice(bad.indexOf(o)).some(b => b.id === p.id) && !carried(o, o, now).has(p.id));
    const spot = findFreeSpot(o, rest, room);
    if (spot) put(o, spot); else stuck.push(o.id);
  }
  for (const [id, p] of settle(now, room)) now = now.map(o => (o.id === id ? { ...o, ...p } : o));
  const moved = now.filter(o => { const b = all.find(p => p.id === o.id)!; return Math.hypot(o.x - b.x, o.z - b.z) > 0.005 || Math.abs(o.y - b.y) > 0.005 || Math.abs(o.rotation_y - b.rotation_y) > 1e-3; }).map(o => o.id);
  return { objs: now, moved, stuck };
}
