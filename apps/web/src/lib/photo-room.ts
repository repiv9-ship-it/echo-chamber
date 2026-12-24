/**
 * Room photos → room draft (pure, unit-tested).
 *
 * Each photo is taken from a known place: with your back against one wall facing the opposite one, or from a corner
 * facing the opposite corner. The vision model says where things are IN THE PICTURE; this file turns that into metres:
 *  1. fitCameras (camera.ts): lens, tilt and standing place of every photo, and the room size if nobody measured it;
 *  2. locate: the line of sight to an object's lowest edge meets the floor where it stands; wall things meet their wall.
 *     Each position comes with its error range;
 *  3. merge: the same object seen in several photos becomes one, at the weighted average of the estimates;
 *  4. arrange: sizes, orientation (backs to walls, chairs to tables), then the editor's own collision rules.
 */
import { PHOTO_TYPES, type PhotoFloor, type PhotoItem, type PhotoScan, type PhotoType } from '@echo/shared';
import { fitCameras, poseOf, rayAt, type Camera, type PhotoView, type RoomSize, type ScannedPhoto, type V2 } from './camera';
import { collision, corners, findFreeSpot, onWall, resolvePlacement, type LayoutKind, type LayoutObj, type Mount, type RoomDims } from './layout';

export const PHOTO_VIEWS = ['wall-1', 'wall-2', 'wall-3', 'wall-4', 'corner-1', 'corner-2', 'corner-3', 'corner-4'] as const;
export { poseOf, type PhotoView, type ScannedPhoto };
/** One object of the room, before it is placed. x/z in metres from the room centre. */
export interface Found { id: string; type: PhotoType; x: number; z: number; rotation: number; width: number; confidence: number;
  /** 95 % error range of the position (m) */
  err?: number;
  /** things on a wall: lower and upper edge above the floor (m) */
  bottom?: number; top?: number;
  seen: { view: PhotoView; box: PhotoItem['box'] }[] }

/**
 * Vision models disagree on whether y counts from 0 to 1000 over the picture's height or over its longest side.
 * Photos are therefore sent as squares (photo top-left, grey padding): both mean the same there. This maps the answer back.
 */
export function fromSquare(scan: PhotoScan, width: number, height: number): PhotoScan {
  const m = Math.max(width, height), X = (v: number) => Math.min(1000, (v * m) / width), Y = (v: number) => Math.min(1000, (v * m) / height);
  const inX = (v: number | null) => (v === null || (v * m) / width > 1005 ? null : X(v)), inY = (v: number | null) => (v === null || (v * m) / height > 1005 ? null : Y(v));
  const items = scan.items.map(i => ({ ...i, box: [X(i.box[0]), Y(i.box[1]), X(i.box[2]), Y(i.box[3])] as PhotoItem['box'] })).filter(i => i.box[2] - i.box[0] > 3 && i.box[3] - i.box[1] > 3);
  return { ...scan, items, farWall: { left: inX(scan.farWall.left), right: inX(scan.farWall.right), floor: inY(scan.farWall.floor), ceiling: inY(scan.farWall.ceiling) } };
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** How each type is mounted and which models can stand for it (the closest width is used). */
type Model = { kind?: LayoutKind; items?: string[]; mount?: Mount; back?: boolean; group: string; seat?: boolean; table?: boolean };
export const PHOTO_MODELS: Record<PhotoType, Model> = {
  door: { kind: 'door', mount: 'wall', group: 'door' }, window: { kind: 'window', mount: 'wall', group: 'window' }, glass_wall: { kind: 'window', mount: 'wall', group: 'glass' }, pillar: { kind: 'pillar', group: 'pillar' },
  rack: { kind: 'rack', group: 'rack', back: true }, ups: { kind: 'ups', group: 'ups', back: true }, cooling: { kind: 'cooling', group: 'cooling', back: true },
  ac_wall: { items: ['fix-ac-split'], mount: 'wall', group: 'ac' }, ac_ceiling: { items: ['fix-ac-cassette'], mount: 'ceiling', group: 'ac-ceiling' },
  radiator: { items: ['fix-radiator'], mount: 'wall', group: 'radiator' }, extinguisher: { items: ['store-extinguisher-wall'], mount: 'wall', group: 'extinguisher' }, electrical_panel: { items: ['fix-electrical-panel'], mount: 'wall', group: 'panel' },
  desk: { items: ['desk-fixed-120', 'desk-fixed-140', 'desk-fixed-160', 'desk-fixed-180'], group: 'table', table: true, back: true },
  office_chair: { items: ['chair-task'], group: 'seat', seat: true }, chair: { items: ['seat-shell-dowel'], group: 'seat', seat: true }, armchair: { items: ['armchair'], group: 'seat', seat: true }, stool: { items: ['stool-bar'], group: 'seat', seat: true },
  meeting_table: { items: ['meet-tbl-160', 'meet-tbl-180', 'table-meet-240', 'meet-tbl-300', 'meet-tbl-360'], group: 'table', table: true }, round_table: { items: ['meet-tbl-round-120', 'meet-tbl-round-150'], group: 'table', table: true },
  coffee_table: { items: ['coffee-table-round', 'lounge-table-coffee-wood'], group: 'low-table', table: true },
  sofa: { items: ['sofa-2', 'sofa-3'], group: 'sofa', back: true }, bench: { items: ['seat-bench-120', 'seat-bench-180'], group: 'bench', back: true }, bed: { items: ['lounge-daybed'], group: 'bed', back: true },
  cabinet: { items: ['store-sideboard', 'store-credenza'], group: 'storage', back: true }, tall_cabinet: { items: ['store-cabinet-supply'], group: 'storage', back: true }, drawers: { items: ['store-file-vertical-3', 'store-file-lateral-3'], group: 'storage', back: true },
  bookcase: { items: ['bookcase-open', 'store-cube-4x2'], group: 'storage', back: true }, lockers: { items: ['store-lockers-6', 'lockers-12', 'store-lockers-18'], group: 'storage', back: true },
  monitor: { items: ['monitor-24', 'acc-monitor-27'], mount: 'surface', group: 'monitor' }, laptop: { items: ['laptop'], mount: 'surface', group: 'laptop' },
  tv: { items: ['tech-tv-wall-43', 'tech-tv-wall-55', 'tech-tv-wall-65', 'tech-tv-wall-75', 'tech-tv-wall-85'], mount: 'wall', group: 'wall-flat' }, tv_stand: { items: ['tv-cart-65'], group: 'tv-stand', back: true },
  printer: { items: ['tech-copier-mfp'], group: 'printer', back: true }, projector_screen: { items: ['tech-projection-screen'], mount: 'wall', group: 'wall-flat' },
  whiteboard: { items: ['meet-whiteboard-wall-120', 'meet-whiteboard-wall-240'], mount: 'wall', group: 'wall-flat' }, whiteboard_wheels: { items: ['whiteboard-mobile'], group: 'tv-stand', back: true }, picture: { items: ['decor-art-abstract-large', 'decor-art-canvas-landscape'], mount: 'wall', group: 'wall-flat' },
  fridge: { items: ['fridge', 'kitchen-fridge-double'], group: 'fridge', back: true }, kitchen_counter: { items: ['kitchen-base-60', 'kitchen-base-120'], group: 'kitchen', back: true }, kitchen_sink: { items: ['kitchen-sink-120'], group: 'kitchen', back: true },
  water_cooler: { items: ['kitchen-water-cooler'], group: 'water', back: true }, vending_machine: { items: ['kitchen-vending-machine'], group: 'fridge', back: true }, coffee_machine: { items: ['kitchen-coffee-drip', 'espresso-machine'], mount: 'surface', group: 'coffee' },
  plant: { items: ['plant-monstera-small', 'plant-rubber'], group: 'plant' }, floor_lamp: { items: ['lamp-floor-drum'], group: 'lamp' }, ceiling_fan: { items: ['fix-fan-ceiling'], mount: 'ceiling', group: 'fan' },
  bin: { items: ['kitchen-step-bin'], group: 'bin' }, coat_stand: { items: ['store-coat-stand'], group: 'lamp' }
};
const NAMES: Partial<Record<PhotoType, string>> = {
  glass_wall: 'Glass wall',  rack: 'Server rack', ups: 'UPS', cooling: 'Cooling unit', pillar: 'Pillar', ac_wall: 'Air conditioner, wall', ac_ceiling: 'Air conditioner, ceiling', office_chair: 'Office chair', chair: 'Chair', meeting_table: 'Meeting table',
  coffee_table: 'Coffee table', tall_cabinet: 'Tall cabinet', monitor: 'Monitor', laptop: 'Laptop', tv_stand: 'TV on a stand', printer: 'Printer', whiteboard: 'Whiteboard', plant: 'Plant', kitchen_sink: 'Kitchen sink', tv: 'TV'
};
export const photoTypeName = (t: PhotoType) => { if (NAMES[t]) return NAMES[t]!; const s = PHOTO_TYPES[t].split(/ \(|, | or /)[0]; return s[0].toUpperCase() + s.slice(1); };

// ---------------------------------------------------------------- from the picture into the room
interface Spot { x: number; z: number; width: number; weight: number; facing: V2 | null;
  /** 95 % error range of the position (m) */
  err: number; bottom?: number; top?: number;
  /** runs out of the picture: only its direction is known, and that it is no further away than this */
  cut: boolean }
const PX = 12;                                         // how far off the edges of a box typically are (of 1000)

/** Along a horizontal line of sight: distance (in units of h) to the wall it meets, and which way that wall runs. */
function toWall(at: V2, h: V2, w: number, d: number): { t: number; alongX: boolean } {
  const tx = Math.abs(h[0]) > 1e-6 ? ((Math.sign(h[0]) * w) / 2 - at[0]) / h[0] : Infinity, tz = Math.abs(h[1]) > 1e-6 ? ((Math.sign(h[1]) * d) / 2 - at[1]) / h[1] : Infinity;
  return tx < tz ? { t: Math.max(0, tx), alongX: false } : { t: Math.max(0, tz), alongX: true };
}
/** Position in the room of something seen at `box`. */
export function locate(it: PhotoItem, c: Camera, room: RoomSize): Spot {
  const m = PHOTO_MODELS[it.type], [x1, y1, x2, y2] = it.box, xm = (x1 + x2) / 2, { w, d, h } = room;
  const facing: V2 | null = it.facing === 'camera' ? [-c.dir[0], -c.dir[1]] : it.facing === 'away' ? c.dir : it.facing === 'left' ? [-c.right[0], -c.right[1]] : it.facing === 'right' ? c.right : null;
  const go = (v: V2, t: number): V2 => [c.at[0] + v[0] * t, c.at[1] + v[1] * t];

  if (m.mount === 'wall') {
    const ym = (y1 + y2) / 2, hit = (x: number) => { const v = rayAt(c, x, ym).h, k = toWall(c.at, v, w, d); return { p: go(v, k.t), ...k }; };
    const mid = hit(xm), axis = mid.alongX ? 0 : 1;
    // both ends on the same wall line, also when one of them is seen past the room's corner
    const end = (x: number) => { const v = rayAt(c, x, ym).h, line = mid.p[1 - axis], t = (line - c.at[1 - axis]) / v[1 - axis]; return t > 0 ? clamp(go(v, t)[axis], -(axis ? d : w) / 2, (axis ? d : w) / 2) : mid.p[axis]; };
    let a = end(x1), b = end(x2);
    // glass that runs out of the picture goes on to the corner
    if (it.type === 'glass_wall') { const way = Math.sign(b - a) || 1, L = (axis ? d : w) / 2; if (x1 <= 8) a = -way * L; if (x2 >= 992) b = way * L; }
    const centre = (a + b) / 2, p: V2 = mid.alongX ? [centre, mid.p[1]] : [mid.p[0], centre];
    const reach = Math.hypot(p[0] - c.at[0], p[1] - c.at[1]), high = (y: number) => { const v = rayAt(c, xm, y); return clamp(c.eye + (v.up / Math.hypot(...v.h)) * reach, 0, h); };
    const err = Math.abs(end(xm + PX) - end(xm - PX)) / 2 + 0.03 * reach;
    return { x: p[0], z: p[1], width: Math.abs(b - a), weight: it.confidence / (0.03 + err * err), facing: null, err, bottom: y2 > 985 ? undefined : high(y2), top: y1 < 15 ? undefined : high(y1), cut: false };
  }
  const plane = m.mount === 'surface' ? 0.74 : m.mount === 'ceiling' ? h : 0, y = m.mount === 'ceiling' ? (y1 + y2) / 2 : y2;
  const at = (x: number, yy: number) => {
    const v = rayAt(c, x, yy), L = Math.hypot(...v.h), dir: V2 = [v.h[0] / L, v.h[1] / L], far = toWall(c.at, dir, w, d).t;
    const t = (plane - c.eye) / (v.up / L);
    return { dir, dist: t > 0 && Number.isFinite(t) ? clamp(t, 0.4, far) : far, far };
  };
  const s = at(xm, y), near = at(xm, Math.min(1000, y + PX)), beyond = at(xm, y - PX);
  const cut = y2 >= 970 || x1 <= 8 || x2 >= 992;       // runs out of the picture: position and width unreliable
  const along = s.dist * Math.abs(s.dir[0] * c.dir[0] + s.dir[1] * c.dir[1]), depth = along * Math.cos(c.tilt) + (c.eye - plane) * Math.sin(c.tilt);
  const width = (((x2 - x1) / 1000) * c.width / c.f) * depth;
  // the lowest visible edge is the front of the object: its middle is a bit further
  const mid = Math.min(s.far, s.dist + (m.mount ? 0.1 : clamp(width * 0.35, 0.12, 0.45)));
  const q = go(s.dir, mid), err = Math.max(Math.abs(near.dist - s.dist), Math.abs(beyond.dist - s.dist)) + ((PX / 1000) * c.width / c.f) * mid + 0.03 * mid + (m.mount ? 0.05 : 0.08);
  return { x: clamp(q[0], -w / 2, w / 2), z: clamp(q[1], -d / 2, d / 2), width, weight: (it.confidence * (cut ? 0.2 : 1)) / (0.03 + err * err), facing, err: cut ? Math.max(1, err) : err, cut };
}

// ---------------------------------------------------------------- one object per real object
const toSegment = (x: number, z: number, a: V2, b: V2) => {
  const vx = b[0] - a[0], vz = b[1] - a[1], t = clamp(((x - a[0]) * vx + (z - a[1]) * vz) / (vx * vx + vz * vz || 1), 0, 1);
  return Math.hypot(x - a[0] - vx * t, z - a[1] - vz * t);
};
/**
 * What really stands in this room. Behind a glass wall is another room: a thing whose foot is above the bottom edge of
 * the glass stands behind it. And a plant whose foot is well above the floor line is on a shelf, not on the floor.
 */
export function inThisRoom(scan: PhotoScan): PhotoItem[] {
  const glass = scan.items.filter(i => i.type === 'glass_wall'), floor = scan.farWall.floor;
  return scan.items.filter(i => {
    const [x1, , x2, y2] = i.box, m = PHOTO_MODELS[i.type];
    if (i.type === 'glass_wall' || i.type === 'door' || m.mount === 'ceiling') return true;
    if (i.type === 'plant' && floor !== null && y2 < floor - 60) return false;
    return !glass.some(({ box: g }) => (x1 + x2) / 2 > g[0] && (x1 + x2) / 2 < g[2] && y2 < g[3] - 10);
  });
}
/** Merges what all photos show. Two things in the same photo are never the same object. */
export function mergeScans(photos: ScannedPhoto[], size: RoomSize, measured = true): { found: Found[]; floor: PhotoFloor | null; room: RoomSize; err: { w: number; d: number } | null } {
  type Cluster = { group: string; views: Set<PhotoView>; spots: (Spot & { item: PhotoItem; view: PhotoView })[]; x: number; z: number };
  const clusters: Cluster[] = [];
  const usable = photos.filter(p => p.scan.isRoom);
  const fit = usable.length ? fitCameras(usable, size, measured) : null, room = fit?.room ?? size;
  // straight views first: they place things better than views from a corner
  const views = usable.map((p, i) => ({ p, c: fit!.cameras[i] })).sort((a, b) => PHOTO_VIEWS.indexOf(a.p.view) - PHOTO_VIEWS.indexOf(b.p.view)).map(({ p, c: pose }) => {
    return { p, pose, all: inThisRoom(p.scan).filter(i => i.confidence >= 0.35).map(item => ({ ...locate(item, pose, room), item, view: p.view })) };
  });
  // what is seen whole first, in every photo; then what is cut off at an edge, which is usually one of those again
  for (const cutPass of [false, true]) for (const { p, pose, all } of views) {
    const spots = all.filter(s => s.cut === cutPass);
    const pairs: { s: number; c: Cluster; dist: number }[] = [];
    spots.forEach((s, i) => clusters.forEach(c => {
      const m = PHOTO_MODELS[s.item.type];
      const tables = ['table', 'low-table'];
      if (c.group !== m.group && !(cutPass && tables.includes(c.group) && tables.includes(m.group))) return;
      const far = Math.hypot(s.x - pose.at[0], s.z - pose.at[1]);
      const limit = (m.seat ? 0.7 : 0.8) + 0.12 * far + (m.table || m.group === 'sofa' ? 0.4 : 0);
      const dist = cutPass ? toSegment(c.x, c.z, pose.at, [s.x, s.z]) : Math.hypot(s.x - c.x, s.z - c.z);
      if (dist <= limit) pairs.push({ s: i, c, dist });
    }));
    pairs.sort((a, b) => a.dist - b.dist);
    const taken = new Set<number>();
    for (const { s, c } of pairs) {
      if (taken.has(s) || c.views.has(p.view)) continue;
      taken.add(s); c.views.add(p.view); c.spots.push(spots[s]);
      if (cutPass) continue;                             // says nothing about the position
      const W = c.spots.reduce((n, q) => n + q.weight, 0);
      c.x = c.spots.reduce((n, q) => n + q.x * q.weight, 0) / W; c.z = c.spots.reduce((n, q) => n + q.z * q.weight, 0) / W;
    }
    spots.forEach((s, i) => { if (!taken.has(i)) clusters.push({ group: PHOTO_MODELS[s.item.type].group, views: new Set([p.view]), spots: [s], x: s.x, z: s.z }); });
  }
  const found = clusters.map((c, i): Found => {
    const best = [...c.spots].sort((a, b) => b.weight - a.weight), votes = new Map<PhotoType, number>();
    for (const s of c.spots) votes.set(s.item.type, (votes.get(s.item.type) ?? 0) + s.weight);
    const type = [...votes].sort((a, b) => b[1] - a[1])[0][0];
    const miss = c.spots.reduce((n, s) => n * (1 - (s.cut ? 0.6 : 0.85) * s.item.confidence), 1);     // several sightings = more certain
    const f = best.find(s => s.facing)?.facing;
    // the widest reliable view shows the real width
    const width = Math.max(...best.slice(0, 2).map(s => s.width));
    // several photos narrow the position down, unless they disagree
    const sure = c.spots.filter(q => !q.cut), W = sure.reduce((n, q) => n + q.weight, 0) || 1;
    const spread = 2 * Math.sqrt(sure.reduce((n, q) => n + q.weight * ((q.x - c.x) ** 2 + (q.z - c.z) ** 2), 0) / W / Math.max(1, sure.length - 1));
    const err = sure.length ? Math.max(1 / Math.sqrt(sure.reduce((n, q) => n + 1 / q.err ** 2, 0)), spread, 0.05) : best[0].err;
    const edge = (k: 'bottom' | 'top') => best.find(q => q[k] !== undefined)?.[k];
    return { id: `f${i}`, type, x: c.x, z: c.z, rotation: f ? Math.atan2(f[0], f[1]) : 0, width, confidence: Math.round((1 - miss) * 100) / 100, err: Math.round(err * 100) / 100, bottom: edge('bottom'), top: edge('top'), seen: best.map(s => ({ view: s.view, box: s.item.box })) };
  });
  const floors = usable.map(p => p.scan.floor).filter(Boolean) as PhotoFloor[];
  const floor = [...new Set(floors)].sort((a, b) => floors.filter(x => x === b).length - floors.filter(x => x === a).length)[0] ?? null;
  return { found, floor, room, err: measured ? null : fit?.err ?? null };
}

// ---------------------------------------------------------------- arranging the draft
export interface ModelSize { kind: LayoutKind; item?: string; name: string; w: number; d: number; h: number; mount: Mount; elev: number; surface: number | null }
export interface Placed extends LayoutObj { found: Found; model: ModelSize; moved: number }

/**
 * Server racks stand side by side in straight rows, but a photo along an aisle only gives rough positions for each.
 * Three or more close together, or side by side in a photo, become one row: same line, no gaps, doors towards where the photo was taken from.
 * null: counted too often, there is no room for it in its row.
 */
export function rackRows(found: Found[], room: { w: number; d: number }, size: { w: number; d: number }): Map<string, { x: number; z: number; rotation: number } | null> {
  const out = new Map<string, { x: number; z: number; rotation: number } | null>(), left = found.filter(f => f.type === 'rack');
  const rows: { ids: string[]; alongZ: boolean; line: number; mid: number; side: number }[] = [];
  while (left.length) {
    const g = [left.pop()!];
    for (let i = 0; i < g.length; i++) for (let k = left.length - 1; k >= 0; k--) if (Math.hypot(left[k].x - g[i].x, left[k].z - g[i].z) < 1.3 || touching(left[k], g[i])) g.push(...left.splice(k, 1));
    if (g.length < 3) continue;
    const range = (v: number[]) => Math.max(...v) - Math.min(...v), alongZ = range(g.map(f => f.z)) >= range(g.map(f => f.x));
    const a = (f: { x: number; z: number }) => (alongZ ? f.z : f.x), c = (f: { x: number; z: number }) => (alongZ ? f.x : f.z);
    const pitch = size.w + 0.01, L = alongZ ? room.d : room.w, W = alongZ ? room.w : room.d;
    g.sort((p, q) => a(p) - a(q));
    const line = clamp(g.map(c).sort((p, q) => p - q)[g.length >> 1], -W / 2 + size.d / 2 + 0.02, W / 2 - size.d / 2 - 0.02);
    // far racks blur together and get over-counted: a row holds no more than fit in the length it covers
    const most = Math.min(Math.round((a(g[g.length - 1]) - a(g[0])) / pitch) + 1, Math.floor((L - 0.04) / pitch));
    const keep = new Set([...g].sort((p, q) => q.confidence - p.confidence).slice(0, most)), fit = g.filter(f => keep.has(f));
    for (const f of g) if (!keep.has(f)) out.set(f.id, null);
    const len = fit.length * pitch;
    const mid = clamp((a(g[0]) + a(g[g.length - 1])) / 2, -L / 2 + len / 2 + 0.02, L / 2 - len / 2 - 0.02);
    const view = g[0].seen[0]?.view, at = view ? poseOf(view, room.w, room.d).at : [0, 0];
    const side = Math.sign((alongZ ? at[0] : at[1]) - line) || 1;
    rows.push({ ids: fit.map(f => f.id), alongZ, line, mid, side });
  }
  // two rows facing each other across an aisle start at the same end
  for (const r of rows) for (const o of rows) if (r !== o && r.alongZ === o.alongZ && r.side !== o.side && r.ids.length <= o.ids.length && Math.abs(r.mid - o.mid) < 1.5) {
    const L = r.alongZ ? room.d : room.w, half = (r.ids.length * (size.w + 0.01)) / 2;
    r.mid = clamp(o.mid - (o.ids.length * (size.w + 0.01)) / 2 + half, -L / 2 + half + 0.02, L / 2 - half - 0.02);
  }
  for (const r of rows) r.ids.forEach((id, i) => {
    const t = r.mid + (i - (r.ids.length - 1) / 2) * (size.w + 0.01);
    out.set(id, r.alongZ ? { x: r.line, z: t, rotation: (r.side * Math.PI) / 2 } : { x: t, z: r.line, rotation: r.side > 0 ? 0 : Math.PI });
  });
  return out;
}

/** Side by side in one photo, with hardly a gap between them. */
function touching(a: Found, b: Found) {
  return a.seen.some(s => b.seen.some(q => {
    if (s.view !== q.view) return false;
    const [p, r] = s.box[0] <= q.box[0] ? [s.box, q.box] : [q.box, s.box];
    const gap = r[0] - p[2], w = Math.min(p[2] - p[0], r[2] - r[0]);
    return gap < 0.3 * w && gap > -0.5 * w && Math.min(p[3], r[3]) - Math.max(p[1], r[1]) > 0.5 * Math.min(p[3] - p[1], r[3] - r[1]);
  }));
}

/** Places the found objects with the editor's own rules. `skipped` lists what had no free spot. */
export function arrange(found: Found[], room: RoomDims, existing: LayoutObj[], sizeOf: (m: { kind?: LayoutKind; item?: string }) => ModelSize | null): { placed: Placed[]; skipped: Found[] } {
  // panes on both sides of every door in the glass, so the door stays a door
  const glassPanes = (o: LayoutObj): LayoutObj[] => {
    const alongX = Math.abs(Math.cos(o.rotation_y)) > 0.5, L = alongX ? room.w : room.d, at = alongX ? o.x : o.z, W = Number(o.width_m);
    const full = W > L * 0.75;                            // most of the wall: then all of it
    let spans: [number, number][] = [[full ? -L / 2 + 0.05 : Math.max(-L / 2 + 0.05, at - W / 2), full ? L / 2 - 0.05 : Math.min(L / 2 - 0.05, at + W / 2)]];
    for (const p of [...existing, ...placed]) {
      if (p.kind !== 'door' || Math.abs(alongX ? p.z - o.z : p.x - o.x) > 0.3) continue;
      const c = alongX ? p.x : p.z, h = Number(p.width_m) / 2 + 0.06;
      spans = spans.flatMap(([a, b]): [number, number][] => (c + h <= a || c - h >= b ? [[a, b]] : [[a, c - h], [c + h, b]]));
    }
    return spans.filter(([a, b]) => b - a >= 0.4).map(([a, b], i) => ({ ...o, id: i ? `${o.id}-${i}` : o.id, width_m: b - a, ...(alongX ? { x: (a + b) / 2 } : { z: (a + b) / 2 }) }));
  };
  // three monitors need a desk that holds three monitors, whatever its measured width
  const carries = (f: Found) => f.seen.length ? Math.max(...f.seen.map(s => found.filter(o => PHOTO_MODELS[o.type].group === 'monitor' && o.seen.some(q => q.view === s.view
    && (q.box[0] + q.box[2]) / 2 > s.box[0] - 20 && (q.box[0] + q.box[2]) / 2 < s.box[2] + 20 && q.box[3] > s.box[1] - 80 && q.box[3] < s.box[3])).length)) : 0;
  const quarter = (r: number) => (Math.round(r / (Math.PI / 2)) * Math.PI) / 2 || 0;
  const rackSize = sizeOf({ kind: 'rack' }), rows = rackSize ? rackRows(found, room, rackSize) : new Map<string, { x: number; z: number; rotation: number } | null>();
  const cands = found.map(f => {
    const m = PHOTO_MODELS[f.type], options = (m.kind ? [sizeOf({ kind: m.kind })] : (m.items ?? []).map(item => sizeOf({ item }))).filter(Boolean) as ModelSize[];
    // three in one photo: the small model, or they do not fit on a desk
    const many = m.group === 'monitor' && f.seen.some(s => found.filter(o => PHOTO_MODELS[o.type].group === 'monitor' && o.seen.some(q => q.view === s.view)).length > 2);
    if (many) options.sort((a, b) => a.w - b.w).splice(1);
    const need = m.table ? carries(f) * 0.58 : 0, wide = options.filter(o => o.w >= need);
    const model = (wide.length ? wide : options.sort((a, b) => b.w - a.w).slice(0, 1)).sort((a, b) => Math.abs(a.w - f.width) - Math.abs(b.w - f.width))[0];
    return model ? { f, m, model } : null;
  }).filter(c => c !== null);
  // doors reserve their swing first, then big things, then seats around them, then what stands on tables
  const rank = (c: typeof cands[number]) => (c.f.type === 'door' ? 0 : c.m.mount === 'wall' ? 1 : rows.has(c.f.id) ? 1.5 : c.m.mount === 'surface' ? 4 : c.m.seat ? 3 : 2);
  cands.sort((a, b) => rank(a) - rank(b) || b.model.w * b.model.d - a.model.w * a.model.d);

  const placed: Placed[] = [], skipped: Found[] = [];
  for (const { f, m, model } of cands) {
    const all = [...existing, ...placed];
    let o: LayoutObj = { id: f.id, kind: model.kind, x: f.x, z: f.z, y: m.mount === 'wall' && f.type !== 'door' ? clamp(f.bottom ?? (f.type === 'window' ? 1 : model.elev), 0, Math.max(0, (room.h ?? 3) - model.h)) : 0, rotation_y: quarter(f.rotation), width_m: model.w, depth_m: model.d, height_m: model.h, mount: model.mount, surface: model.surface };
    if (f.type === 'window') {
      const high = f.top !== undefined && f.bottom !== undefined ? clamp(Math.round((f.top - f.bottom) * 20) / 20, 0.4, (room.h ?? 3) - 0.1) : model.h;
      o = { ...o, width_m: clamp(Math.round(f.width * 10) / 10, 0.4, 4), height_m: high, y: clamp(o.y, 0, (room.h ?? 3) - high) };
    }
    if (f.type === 'pillar') { const wide = clamp(Math.round(f.width * 20) / 20, 0.2, 1.2); o = { ...o, width_m: wide, depth_m: wide }; }
    if (f.type === 'glass_wall') {
      const h = (room.h ?? 3) - 0.35, on = resolvePlacement({ ...o, y: 0.05, width_m: 0.5, height_m: h }, o.x, o.z, [], room).obj;
      const panes = glassPanes({ ...on, width_m: f.width }).filter(g => !collision(g, [...existing, ...placed]));
      if (panes.length) placed.push(...panes.map(g => ({ ...g, found: f, model, moved: 0 }))); else skipped.push(f);
      continue;
    }
    const row = rows.get(f.id);
    if (row === null) { skipped.push(f); continue; }
    if (row) o = { ...o, x: row.x, z: row.z, rotation_y: row.rotation };
    if (!m.mount && m.back && !row) {
      // storage, sofas, racks... close to a wall stand against it
      const gaps: [number, number, V2][] = [[f.z + room.d / 2, 0, [f.x, -room.d / 2]], [room.w / 2 - f.x, -Math.PI / 2, [room.w / 2, f.z]], [room.d / 2 - f.z, Math.PI, [f.x, room.d / 2]], [f.x + room.w / 2, Math.PI / 2, [-room.w / 2, f.z]]];
      const facing = quarter(f.rotation), near = gaps.filter(g => g[0] < model.d / 2 + 0.55);
      const wall = near.find(g => Math.cos(g[1] - facing) > 0.9) ?? near.sort((a, b) => a[0] - b[0])[0];
      if (wall) o = { ...o, rotation_y: wall[1], x: wall[2][0] + Math.sin(wall[1]) * (model.d / 2 + 0.01), z: wall[2][1] + Math.cos(wall[1]) * (model.d / 2 + 0.01) };
    }
    if (m.seat) {
      const t = placed.filter(p => PHOTO_MODELS[p.found.type].table).map(p => ({ p, k: Math.hypot(p.x - o.x, p.z - o.z) })).sort((a, b) => a.k - b.k)[0];
      if (t && t.k < Number(t.p.width_m) / 2 + 1.1) {
        // look at the closest edge of the table, not at its centre
        const c = Math.cos(t.p.rotation_y), s = Math.sin(t.p.rotation_y), dx = o.x - t.p.x, dz = o.z - t.p.z;
        const lx = (dx * c - dz * s) / (Number(t.p.width_m) / 2), lz = (dx * s + dz * c) / (Number(t.p.depth_m) / 2);
        o.rotation_y = Math.abs(lx) > Math.abs(lz) ? t.p.rotation_y + (lx > 0 ? -1 : 1) * Math.PI / 2 : t.p.rotation_y + (lz > 0 ? Math.PI : 0);
      }
    }
    if (m.mount === 'surface') {
      const hostOf = (at: { x: number; z: number }) => all.filter(p => p.surface != null && !onWall(p)).map(p => ({ p, k: Math.min(...corners(p).map(c => Math.hypot(c[0] - at.x, c[1] - at.z)), Math.hypot(p.x - at.x, p.z - at.z)) })).sort((a, b) => a.k - b.k)[0];
      const host = hostOf(o);
      if (!host || host.k > 1.2) { skipped.push(f); continue; }
      const { p } = host, c = Math.cos(p.rotation_y), s = Math.sin(p.rotation_y);
      const mx = Math.max(0, Number(p.width_m) / 2 - model.w / 2), along = (at: { x: number; z: number }) => (at.x - p.x) * c - (at.z - p.z) * s, lz = PHOTO_MODELS[f.type].group === 'monitor' ? -Number(p.depth_m) * 0.2 : 0;
      let lx = clamp(along(o), -mx, mx);
      // several monitors on one desk stand next to each other, evenly, around their common middle
      const row = PHOTO_MODELS[f.type].group === 'monitor' ? cands.filter(q => q.m.group === 'monitor' && hostOf(q.f)?.p.id === p.id && hostOf(q.f)!.k <= 1.2).map(q => q.f).sort((a, b) => along(a) - along(b)) : [];
      const step = model.w + 0.04, half = ((row.length - 1) * step) / 2;
      if (row.length > 1 && half <= mx + 1e-6) lx = clamp(row.reduce((n, q) => n + along(q), 0) / row.length, half - mx, mx - half) - half + row.indexOf(f) * step;
      o = { ...o, x: p.x + lx * c + lz * s, z: p.z - lx * s + lz * c, rotation_y: p.rotation_y };
      // slide along the table until nothing overlaps; never onto the floor
      let ok: LayoutObj | null = null;
      for (let k = 0; k <= 24 && !ok; k++) {
        const l = lx + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.1;
        if (Math.abs(l) > mx + 1e-6) continue;
        const r = resolvePlacement(o, p.x + l * c + lz * s, p.z - l * s + lz * c, all, room);
        if (r.ok && r.obj.y > 0) ok = r.obj;
      }
      if (ok) placed.push({ ...ok, found: f, model, moved: 0 }); else skipped.push(f);
      continue;
    }
    const spot = findFreeSpot(o, all, room);
    if (!spot || collision(spot, all)) { skipped.push(f); continue; }
    // lined up with its row on purpose: only the distance to the row counts
    const from = row ?? f;
    placed.push({ ...spot, found: f, model, moved: Math.hypot(spot.x - from.x, spot.z - from.z) });
  }
  return { placed, skipped };
}
/** Worth a second look: unsure, moved to fit, or a chair that only one photo shows (chairs are easily counted twice). */
export const needsCheck = (p: { found: Found; moved: number }) => p.found.confidence < 0.7 || p.moved > 1 || (p.found.err ?? 0) > 0.8 || Boolean(PHOTO_MODELS[p.found.type].seat && p.found.seen.length < 2);
