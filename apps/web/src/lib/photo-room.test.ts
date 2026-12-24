import { describe, expect, it } from 'vitest';
import { parsePhotoScan, type PhotoItem, type PhotoType } from '@echo/shared';
import { exifFocal, fitCameras, project, type Camera } from './camera';
import { arrange, fromSquare, inThisRoom, mergeScans, PHOTO_MODELS, poseOf, type ModelSize, type PhotoView, type ScannedPhoto } from './photo-room';
import { collision, fitsInside, type LayoutObj } from './layout';

const room = { w: 8, d: 6, h: 3 };
/** A virtual phone: projects a real room into picture coordinates. back/side: standing somewhere else than asked. */
type Cam = { f?: number; tilt?: number; yaw?: number; eye?: number; back?: number; side?: number; noise?: number };
let seed = 3; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
function shoot(view: PhotoView, things: { type: PhotoType; x: number; z: number; w?: number; h?: number }[], cam: Cam = {}, r = room): ScannedPhoto {
  const { f = 0.6, tilt = 0.12, yaw = 0.05, eye = 1.5, back = 0, side = 0, noise = 0 } = cam;
  const W = 1280, H = 960, pose = poseOf(view, r.w, r.d), cs = Math.cos(yaw), sn = Math.sin(yaw);
  const dir: [number, number] = [pose.dir[0] * cs - pose.right[0] * sn, pose.dir[1] * cs - pose.right[1] * sn];
  const c: Camera = { at: [pose.at[0] - pose.dir[0] * back + pose.right[0] * side, pose.at[1] - pose.dir[1] * back + pose.right[1] * side], eye, dir, right: [-dir[1], dir[0]], f: f * W, tilt, width: W, height: H };
  const j = () => rnd() * 2 * noise, items: PhotoItem[] = [];
  for (const t of things) {
    const wall = PHOTO_MODELS[t.type].mount === 'wall', base = wall && t.type !== 'door' ? 1 : 0, tall = t.h ?? 0.8, half = (t.w ?? 0.8) / 2;
    const alongX = Math.abs(Math.abs(t.z) - r.d / 2) < 0.01, u: [number, number] = wall ? (alongX ? [1, 0] : [0, 1]) : pose.right;
    const pts = [-1, 1].flatMap(k => [base, base + tall].map(y => project(c, t.x + u[0] * half * k, t.z + u[1] * half * k, y)));
    const front = wall ? pts[0] : project(c, t.x - pose.dir[0] * 0.3, t.z - pose.dir[1] * 0.3, 0);
    const x = pts.map(p => p.x), y = pts.map(p => p.y), mid = (Math.min(...x) + Math.max(...x)) / 2;
    if (pts.some(p => p.depth < 0.6) || mid < 0 || mid > 1000) continue;
    const q = (v: number) => Math.min(1000, Math.max(0, v + j()));
    items.push({ type: t.type, box: [q(Math.min(...x)), q(Math.min(...y)), q(Math.max(...x)), q(wall ? Math.max(...y) : front.y)], confidence: 0.9 });
  }
  const half = (pose.wall ?? 0) / 2, mx = pose.dir[0] * r.w / 2, mz = pose.dir[1] * r.d / 2, corner = [[1, -1], [1, 1], [-1, 1], [-1, -1]][Number(view.slice(-1)) - 1];
  const far = (s: number, y: number) => (pose.wall ? project(c, mx + pose.right[0] * half * s, mz + pose.right[1] * half * s, y) : project(c, corner[0] * r.w / 2, corner[1] * r.d / 2, y));
  const seen = (v: number) => (v >= 0 && v <= 1000 ? Math.min(1000, Math.max(0, v + j())) : null);
  return { view, width: W, height: H, scan: { items, isRoom: true, floor: 'oak', farWall: { left: seen(far(-1, 1.35).x), right: seen(far(1, 1.35).x), floor: seen(far(0, 0).y), ceiling: seen(far(0, r.h).y) } } };
}
const size = (m: { kind?: string; item?: string }): ModelSize => {
  const T: Record<string, [number, number, number, number | null]> = { 'meet-tbl-160': [1.6, 0.8, 0.74, 0.74], 'table-meet-240': [2.4, 1.1, 0.74, 0.74], 'chair-task': [0.66, 0.66, 1, null], 'sofa-2': [1.6, 0.9, 0.8, null], 'sofa-3': [2.22, 0.9, 0.8, null], rack: [0.6, 1.07, 2, null], door: [1, 0.08, 2.1, null], window: [1.6, 0.06, 1.2, null], 'monitor-24': [0.56, 0.2, 0.45, null] };
  const t = T[m.item ?? m.kind!] ?? [0.6, 0.6, 1, null];
  return { kind: (m.kind ?? 'item') as ModelSize['kind'], item: m.item, name: 'x', w: t[0], d: t[1], h: t[2], surface: t[3], elev: 1, mount: m.kind === 'door' || m.kind === 'window' ? 'wall' : m.item?.startsWith('monitor') ? 'surface' : 'floor' };
};

const things: { type: PhotoType; x: number; z: number; w?: number; h?: number }[] = [
  { type: 'meeting_table', x: 0.5, z: 0, w: 2.2 }, { type: 'sofa', x: -2, z: -2.5, w: 2.2 }, { type: 'rack', x: 3.5, z: 1.8, w: 0.6, h: 2 }, { type: 'plant', x: -3.4, z: 2.4, w: 0.7 },
  { type: 'office_chair', x: 0, z: -1.2, w: 0.6 }, { type: 'office_chair', x: 1, z: -1.2, w: 0.6 }, { type: 'door', x: 2, z: -3, w: 1, h: 2.1 }, { type: 'window', x: 4, z: -0.5, w: 1.6, h: 1.2 }
];
const views: PhotoView[] = ['wall-1', 'wall-2', 'wall-3', 'wall-4'];

describe('photo room builder', () => {
  it('works out the lens and the tilt', () => {
    const { cameras: [c] } = fitCameras([shoot('wall-1', [], { f: 0.5, tilt: 0.05, yaw: 0 })], room, true);
    expect(c.f / 1280).toBeCloseTo(0.5, 1); expect(c.tilt).toBeCloseTo(0.05, 1);
  });
  it('estimates the room size with an honest range, and says when it cannot', () => {
    const real = { w: 7.2, d: 4.6, h: 2.8 }, start = { w: 5, d: 5, h: 2.8 };
    const door = [{ type: 'door' as const, x: 1, z: -2.3, w: 0.9, h: 2.07 }, { type: 'door' as const, x: 3.6, z: 0.5, w: 0.9, h: 2.07 }];
    const cams: Cam[] = [{ f: 0.72, side: 0.3 }, { f: 0.74, back: -0.1 }, { f: 0.7, tilt: 0.02 }, { f: 0.73, yaw: -0.1 }];
    const { room: got, err } = fitCameras(views.map((v, i) => shoot(v, door, { ...cams[i], noise: 6 }, real)), start, false);
    expect(Math.abs(got.w - real.w) / real.w).toBeLessThan(0.12); expect(Math.abs(got.d - real.d) / real.d).toBeLessThan(0.12);
    expect(Math.abs(got.w - real.w)).toBeLessThan(err.w * 1.2); expect(Math.abs(got.d - real.d)).toBeLessThan(err.d * 1.2);
    expect(err.w).toBeLessThan(2.5);
    // one photo of a bare wall says almost nothing about it
    const bare = shoot('wall-1', [], {}, real); bare.scan.farWall = { left: null, right: null, floor: null, ceiling: null };
    expect(fitCameras([bare], start, false).err.w).toBeGreaterThan(4);
  });
  it('gives positions within their stated error, also with sloppy photos', () => {
    let inside = 0, all = 0;
    for (let k = 0; k < 6; k++) {
      const { found } = mergeScans(views.map(v => shoot(v, things, { f: 0.62 + rnd() * 0.1, tilt: 0.1 + rnd() * 0.15, yaw: rnd() * 0.2, side: rnd() * 0.8, back: rnd() * 0.3, noise: 6 })), room);
      for (const t of things) { const near = found.filter(f => f.type === t.type).map(f => ({ f, k: Math.hypot(f.x - t.x, f.z - t.z) })).sort((a, b) => a.k - b.k)[0]; all++; expect(near.k, t.type).toBeLessThan(1); if (near.k <= near.f.err! * 1.25) inside++; }
    }
    expect(inside / all).toBeGreaterThan(0.8);
  });
  it('measures how high and how wide a window is', () => {
    const { found } = mergeScans([shoot('wall-2', [{ type: 'window', x: 4, z: -0.5, w: 1.6, h: 1.2 }])], room), w = arrange(found, room, [], size).placed[0];
    expect(w.width_m).toBeCloseTo(1.6, 0); expect(w.y).toBeCloseTo(1, 0); expect(Math.abs(w.height_m! - 1.2)).toBeLessThan(0.2);
  });
  it('reads the focal length a phone writes into its photos', () => {
    const b = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 52, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x87, 0x69, 0, 4, 0, 0, 0, 1, 0, 0, 0, 26, 0, 0, 0, 0, 0, 1, 0xa4, 5, 0, 3, 0, 0, 0, 1, 0, 26, 0, 0, 0, 0, 0, 0]);
    expect(exifFocal(b.buffer)).toBeCloseTo(0.751, 2);
    expect(exifFocal(b.slice(0, 30).buffer)).toBeUndefined(); expect(exifFocal(new ArrayBuffer(4))).toBeUndefined();
  });
  it('finds each object once, close to where it really is, from four photos', () => {
    const { found, floor } = mergeScans(views.map(v => shoot(v, things)), room);
    expect(floor).toBe('oak');
    expect(found.map(f => f.type).sort()).toEqual(things.map(t => t.type).sort());
    for (const t of things) expect(Math.min(...found.filter(f => f.type === t.type).map(f => Math.hypot(f.x - t.x, f.z - t.z))), t.type).toBeLessThan(0.45);
  });
  it('recognises a chair cut off at the edge of one photo as the chair seen whole in another', () => {
    const far = { left: null, right: null, floor: null, ceiling: null }, scan = (items: PhotoItem[]) => ({ items, isRoom: true, floor: null, farWall: far });
    const whole = shoot('wall-2', [{ type: 'office_chair', x: 2.5, z: 0.8, w: 0.6 }]);
    const near: ScannedPhoto = { view: 'wall-4', width: 1280, height: 960, scan: scan([{ type: 'office_chair', box: [150, 660, 380, 1000], confidence: 0.95 }]) };
    const { found } = mergeScans([near, whole], room);
    expect(found).toHaveLength(1);
    expect(Math.hypot(found[0].x - 2.5, found[0].z - 0.8)).toBeLessThan(0.6);
    // seen only cut off: kept, but marked as uncertain
    expect(mergeScans([near], room).found[0].confidence).toBeLessThan(0.7);
  });
  it('corner photos add no duplicates', () => {
    const { found } = mergeScans([...views, 'corner-1', 'corner-3'].map(v => shoot(v as PhotoView, things)), room);
    expect(found).toHaveLength(things.length);
  });
  it('arranges a draft without overlaps, sofa against its wall, chairs facing the table, monitors on tables only', () => {
    const { found } = mergeScans(views.map(v => shoot(v, things)), room);
    const mon = (id: string, x: number, z: number) => ({ id, type: 'monitor' as const, x, z, rotation: 0, width: 0.5, confidence: 0.9, seen: [] });
    const { placed, skipped } = arrange([...found, mon('m1', 0.4, 0), mon('m2', 0.5, 0), mon('lost', -3.5, -0.5)], room, [], size);
    expect(skipped.map(s => s.id)).toEqual(['lost']);
    for (const p of placed) { expect(collision(p, placed as LayoutObj[]), p.found.type).toBeNull(); expect(fitsInside(p, room)).toBe(true); }
    const sofa = placed.find(p => p.found.type === 'sofa')!;
    expect(sofa.rotation_y).toBe(0); expect(sofa.z).toBeCloseTo(-2.55, 1); expect(sofa.model.item).toBe('sofa-3');
    for (const c of placed.filter(p => p.found.type === 'office_chair')) expect(Math.cos(c.rotation_y)).toBeCloseTo(1);
    expect(placed.filter(p => p.found.type === 'monitor').map(p => p.y)).toEqual([0.74, 0.74]);
  });
  it('puts racks seen along an aisle in straight rows with their doors to the aisle', () => {
    const rack = (id: string, x: number, z: number) => ({ id, type: 'rack' as const, x, z, rotation: 0, width: 0.9, confidence: 0.9, seen: [{ view: 'wall-1' as const, box: [0, 0, 1, 1] as PhotoItem['box'] }] });
    const wobble = [0.2, -0.3, 0.1, 0.35, -0.1], left = wobble.map((o, i) => rack(`l${i}`, -2 + o, -2 + i * 0.75)), right = wobble.map((o, i) => rack(`r${i}`, 2 - o, -1.8 + i * 0.7));
    const { placed, skipped } = arrange([...left, ...right, rack('alone', 0, 2.4)], room, [], size);
    expect(skipped).toHaveLength(0);
    const L = placed.filter(p => p.id.startsWith('l')), R = placed.filter(p => p.id.startsWith('r'));
    expect(new Set(L.map(p => p.x)).size).toBe(1); expect(new Set(R.map(p => p.x)).size).toBe(1);
    expect(L.every(p => p.rotation_y === Math.PI / 2) && R.every(p => p.rotation_y === -Math.PI / 2)).toBe(true);
    expect(Math.min(...L.map(p => p.z))).toBeCloseTo(Math.min(...R.map(p => p.z)));
    const z = L.map(p => p.z).sort((a, b) => a - b); for (let i = 1; i < z.length; i++) expect(z[i] - z[i - 1]).toBeCloseTo(0.6, 1);
    for (const p of placed) { expect(collision(p, placed as LayoutObj[])).toBeNull(); expect(fitsInside(p, room)).toBe(true); }
  });
  it('puts racks that touch in the photo side by side, however far apart they were estimated', () => {
    const racks = [0, 1, 2, 3, 4].map(i => ({ id: `t${i}`, type: 'rack' as const, x: 3.4, z: -2.6 + i * 1.3, rotation: 0, width: 1.2, confidence: 0.9, seen: [{ view: 'wall-2' as const, box: [70 + i * 170, 260, 235 + i * 170, 850] as PhotoItem['box'] }] }));
    const { placed } = arrange([...racks, { ...racks[0], id: 'plant', type: 'plant', z: 0.6, width: 0.6, seen: [] }], room, [], size);
    const z = placed.filter(p => p.found.type === 'rack').map(p => p.z).sort((a, b) => a - b);
    expect(z).toHaveLength(5);
    for (let i = 1; i < 5; i++) expect(z[i] - z[i - 1]).toBeCloseTo(0.6, 1);
    for (const p of placed) expect(collision(p, placed as LayoutObj[])).toBeNull();
  });
  it('leaves out what stands behind a glass wall or on a shelf, and draws the glass around its door', () => {
    const item = (type: PhotoType, box: PhotoItem['box']): PhotoItem => ({ type, box, confidence: 0.9 });
    const items = [item('glass_wall', [0, 200, 1000, 820]), item('door', [370, 330, 630, 820]), item('desk', [200, 600, 400, 740]), item('tv', [500, 420, 750, 580]), item('plant', [750, 550, 850, 800]), item('plant', [50, 600, 150, 900])];
    const scan = { items, isRoom: true, floor: null, farWall: { left: null, right: null, floor: 820, ceiling: null } };
    expect(inThisRoom(scan)).toEqual([items[0], items[1], items[5]]);
    const { found } = mergeScans([{ view: 'wall-3', width: 1000, height: 1000, scan }], room), { placed, skipped } = arrange(found, room, [], size);
    expect(skipped).toHaveLength(0);
    const door = placed.find(p => p.kind === 'door')!, panes = placed.filter(p => p.found.type === 'glass_wall');
    expect(panes).toHaveLength(2); expect(new Set(panes.map(p => p.id)).size).toBe(2);
    expect(panes.reduce((n, p) => n + p.width_m!, 0)).toBeCloseTo(room.w - 0.1 - door.width_m! - 0.12, 1);
    for (const p of panes) { expect(p.z).toBeCloseTo(3, 1); expect(collision(p, placed as LayoutObj[])).toBeNull(); }
  });
  it('takes a desk wide enough for the monitors on it', () => {
    const sizes = (m: { kind?: string; item?: string }) => (m.item?.startsWith('desk-fixed-') ? { ...size(m), w: Number(m.item.slice(-3)) / 100, d: 0.8, h: 0.74, surface: 0.74 } : m.item === 'acc-monitor-27' ? { ...size(m), w: 0.63 } : size(m));
    const seen = (box: PhotoItem['box']) => [{ view: 'wall-1' as const, box }], base = { x: 0, z: -2.5, rotation: 0, confidence: 0.9 };
    const mons = [0, 1, 2].map(i => ({ ...base, id: `m${i}`, type: 'monitor' as const, x: -0.5 + i * 0.5, width: 0.7, seen: seen([220 + i * 190, 540, 400 + i * 190, 670]) }));
    const { placed, skipped } = arrange([{ ...base, id: 'd', type: 'desk', width: 1.3, seen: seen([150, 700, 930, 900]) }, ...mons], room, [], sizes);
    expect(skipped).toHaveLength(0);
    expect(placed.find(p => p.id === 'd')!.model.w).toBe(1.8);
  });
  it('keeps no more racks in a row than fit in the length it covers', () => {
    const racks = Array.from({ length: 12 }, (_, i) => ({ id: `k${i}`, type: 'rack' as const, x: -2, z: -2 + i * 0.3, rotation: 0, width: 0.3, confidence: 0.8, seen: [] }));
    const { placed, skipped } = arrange(racks, room, [], size);
    expect(placed).toHaveLength(6); expect(skipped).toHaveLength(6);
  });
  it('maps answers for the padded square back to the photo', () => {
    const s = fromSquare({ isRoom: true, floor: null, farWall: { left: 50, right: 950, floor: 450, ceiling: 900 }, items: [
      { type: 'chair', box: [260, 375, 450, 750], confidence: 1 }, { type: 'bin', box: [10, 800, 90, 900], confidence: 1 }] }, 1280, 960);
    expect(s.items).toEqual([{ type: 'chair', box: [260, 500, 450, 1000], confidence: 1 }]);      // the second one lies in the padding
    expect(s.farWall).toEqual({ left: 50, right: 950, floor: 600, ceiling: null });
  });
  it('drops anything outside the vocabulary or the picture', () => {
    const s = parsePhotoScan({ is_room: true, floor: 'lava', far_wall: { left_x: 'x', floor_y: 600 }, items: [
      { type: 'sofa', box: [100, 200, 400, 600], confidence: 2, facing: 'up' }, { type: '__proto__', box: [0, 0, 9, 9] }, { type: 'constructor', box: [1, 1, 99, 99] }, { type: 'bomb', box: [1, 1, 99, 99] }, { type: 'sofa', box: [1, 2, 3] }, { type: 'chair', box: [5000, 1, 2, 3] }, { type: 'sofa', box: [102, 201, 401, 600] }] })!;
    expect(s.items).toEqual([{ type: 'sofa', box: [100, 200, 400, 600], confidence: 1 }]);
    expect(s.floor).toBeNull(); expect(s.farWall).toEqual({ left: null, right: null, floor: 600, ceiling: null });
    expect(parsePhotoScan('no')).toBeNull(); expect(parsePhotoScan({})).toBeNull();
  });
});
