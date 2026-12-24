import { describe, expect, it } from 'vitest';
import { carried, collision, findFreeSpot, fitsInside, footprint, inPartition, refit, resolvePlacement, settle, snapToWall, type LayoutObj, type RoomDims } from './layout';
import type { Area, Pt } from './plan';

const room = { w: 8, d: 6 };
const obj = (id: string, kind: LayoutObj['kind'], x: number, z: number, w: number, d: number, h = 2, rot = 0, y = 0): LayoutObj =>
  ({ id, kind, x, y, z, rotation_y: rot, width_m: w, depth_m: d, height_m: h });

describe('room layout rules', () => {
  it('rotated footprints swap width and depth', () => {
    const f = footprint(obj('a', 'rack', 0, 0, 0.6, 1.2, 2, Math.PI / 2));
    expect(f.x1 - f.x0).toBeCloseTo(1.2); expect(f.z1 - f.z0).toBeCloseTo(0.6);
  });
  it('racks cannot overlap, but a server can stand on a desk', () => {
    const rack = obj('r1', 'rack', 0, 0, 0.6, 1.07);
    expect(collision(obj('r2', 'rack', 0.3, 0, 0.6, 1.07), [rack])?.id).toBe('r1');
    expect(collision(obj('r2', 'rack', 0.6, 0, 0.6, 1.07), [rack])).toBeNull();
    const desk = obj('d', 'desk', 2, 2, 1.6, 0.8, 0.74);
    expect(collision(obj('s', 'server', 2, 2, 0.48, 0.75, 0.18, 0, 0.75), [desk])).toBeNull();
  });
  it('things on a desk move and turn with it, things beside it stay', () => {
    const desk = { ...obj('d', 'item', 0, 0, 1.6, 0.8, 0.74), surface: 0.74 }, mon = { ...obj('m', 'item', 0.5, -0.2, 0.5, 0.2, 0.4, 0, 0.74), mount: 'surface' as const }, bin = obj('b', 'item', 0.5, -0.2, 0.3, 0.3, 0.4);
    const m = carried(desk, { ...desk, x: 2, z: 1, rotation_y: Math.PI }, [desk, mon, bin]);
    expect([...m.keys()]).toEqual(['m']);
    expect(m.get('m')!.x).toBeCloseTo(1.5); expect(m.get('m')!.z).toBeCloseTo(1.2); expect(m.get('m')!.rotation_y).toBeCloseTo(Math.PI);
  });
  it('doors snap flush to the nearest wall and face into the room', () => {
    const d = snapToWall(obj('door', 'door', 3.7, 0.4, 1, 0.08), room);
    expect(d.x).toBeCloseTo(3.95, 1); expect(d.rotation_y).toBeCloseTo(-Math.PI / 2);
    const back = snapToWall(obj('door', 'door', 0, -2.8, 1, 0.08), room);
    expect(back.z).toBeCloseTo(-2.95, 1); expect(back.rotation_y).toBe(0);
  });
  it("nothing can be put where a door swings, and a door can't be dropped on furniture", () => {
    const door = snapToWall(obj('door', 'door', 0, -3, 1, 0.08), room);
    expect(collision(obj('c', 'cabinet', 0, -2.4, 0.8, 0.6, 1.4), [door])?.id).toBe('door');
    const cab = obj('c', 'cabinet', 0, -2.65, 0.8, 0.6, 1.4);
    expect(resolvePlacement(obj('door', 'door', 0, -2.9, 1, 0.08), 0, -2.9, [cab], room).ok).toBe(false);
  });
  it('objects stay inside the room and a free spot is found next to an occupied one', () => {
    expect(resolvePlacement(obj('r', 'rack', 0, 0, 0.6, 1.07), 10, 10, [], room).obj.x).toBeCloseTo(3.7);
    const rack = obj('r1', 'rack', 0, 0, 0.6, 1.07);
    const spot = findFreeSpot(obj('r2', 'rack', 0, 0, 0.6, 1.07), [rack], room)!;
    expect(collision(spot, [rack])).toBeNull();
    expect(Math.hypot(spot.x, spot.z)).toBeLessThan(1.2);
  });

  const surf = (id: string, x: number, z: number, y = 0.74) => ({ ...obj(id, 'item', x, z, 0.4, 0.3, 0.3, 0, y), mount: 'surface' as const });
  const desk = (id: string, x: number, z: number, rot = 0) => obj(id, 'desk', x, z, 1.6, 0.8, 0.74, rot);
  const meeting: Area = { id: 'm', name: 'M', type: 'meeting', pts: [[-4, -3], [0, -3], [0, 0], [-4, 0]] };       // glass walls; two edges on the outer wall

  it('compares turned objects as they really stand', () => {
    const a = obj('a', 'cabinet', 0, 0, 2, 0.4, 1, Math.PI / 4);
    // its bounding box covers this corner, the cabinet does not
    expect(collision(obj('b', 'cabinet', 0.6, 0.6, 0.5, 0.5), [a])).toBeNull();
    expect(collision(obj('b', 'cabinet', 0.6, -0.6, 0.5, 0.5), [a])?.id).toBe('a');
  });
  it('slides along what is in the way instead of getting stuck', () => {
    const rack = obj('r', 'rack', 0, 0, 0.6, 1);
    const r = resolvePlacement(obj('b', 'cabinet', 2, 0.3, 0.8, 0.5), 0.6, 0.3, [rack], room, true);
    expect(r.ok).toBe(true); expect(r.obj.x).toBeCloseTo(0.7, 2); expect(r.obj.z).toBeCloseTo(0.25, 1);
    const turned = resolvePlacement(obj('t', 'cabinet', 2, 0, 0.8, 0.5, 1, 0.5), 0.4, 0.1, [rack], room, true);
    expect(turned.ok).toBe(true); expect(collision(turned.obj, [rack])).toBeNull();
  });
  it('moves flush against a wall and in line with a neighbour when it is nearly there', () => {
    const r = resolvePlacement(obj('a', 'cabinet', 0, 0, 0.8, 0.5), 1, -2.7, [], room);
    expect(r.obj.z).toBeCloseTo(-2.75, 3);
    const n = resolvePlacement(obj('b', 'rack', 0, 0, 0.63, 1), 0.65, 0.05, [obj('r', 'rack', 0, 0, 0.6, 1)], room);
    expect(n.obj.x).toBeCloseTo(0.615, 3); expect(n.obj.z).toBeCloseTo(0, 3); expect(n.ok).toBe(true);
  });
  it('treats partition walls as solid, from both sides, but not where they run along the outer wall', () => {
    const r: RoomDims = { ...room, areas: [meeting] };
    expect(inPartition(obj('c', 'cabinet', 0, -1.5, 0.8, 0.5), r)).toBe(true);
    const a = resolvePlacement(obj('c', 'cabinet', 2, -1.5, 0.8, 0.5), 0.2, -1.5, [], r, true), b = resolvePlacement(obj('c', 'cabinet', -2, -1.5, 0.8, 0.5), -0.2, -1.5, [], r, true);
    expect(a.ok && b.ok).toBe(true); expect(a.obj.x).toBeCloseTo(0.45, 2); expect(b.obj.x).toBeCloseTo(-0.45, 2);
    const w = resolvePlacement(obj('c', 'cabinet', -2, -2.75, 0.8, 0.5), -2, -2.75, [], r);
    expect(w.ok).toBe(true); expect(w.obj.z).toBeCloseTo(-2.75, 2);
    expect(resolvePlacement(obj('c', 'cabinet', 0, -1.5, 0.8, 0.5), 0, -1.5, [], { ...room, areas: [{ ...meeting, wall: 'none' }] }).ok).toBe(true);
  });
  it('keeps the corner of an L-shaped room out of furniture', () => {
    const L: RoomDims = { w: 8, d: 6, outline: [[-4, -3], [4, -3], [4, 0], [0, 0], [0, 3], [-4, 3]] as Pt[] };
    const t = obj('t', 'desk', -0.3, -0.3, 3, 0.8, 0.74, Math.PI / 4);
    expect(fitsInside(t, L)).toBe(true); expect(fitsInside({ ...t, x: -0.05, z: -0.05, depth_m: 1.6 }, L)).toBe(false);
    const p = resolvePlacement(obj('c', 'cabinet', -2, 1, 0.8, 0.5), 0.2, 1, [], L, true);
    expect(p.ok).toBe(true); expect(p.obj.x).toBeCloseTo(-0.4, 2);
  });
  it('lets nothing float and nothing through the ceiling', () => {
    const d = desk('d', 0, 0);
    expect(resolvePlacement(surf('m', 0, 0), 0.3, 0.1, [d], room).obj.y).toBeCloseTo(0.74);
    expect(resolvePlacement(surf('m', 0, 0), 2, 0.1, [d], room).obj.y).toBe(0);
    expect(resolvePlacement(obj('c', 'cabinet', 0, 0, 0.8, 0.5, 1, 0, 1.2), 2, 2, [d], room).obj.y).toBe(0);
    expect(resolvePlacement(obj('s', 'server', 0, 0, 0.5, 0.5, 0.2), 0, 0, [d], room)).toMatchObject({ ok: true, obj: { y: 0.74 } });
    expect(resolvePlacement(obj('r', 'rack', 0, 0, 0.6, 1, 2.4), 0, 0, [], { ...room, h: 2.2 })).toMatchObject({ ok: false, tooTall: true });
    // the desk is gone: the monitor drops to the floor, beside what stands there
    const drop = settle([surf('m', 0, 0), obj('c', 'item', 0, 0, 0.6, 0.6, 0.5)], room);
    expect(drop.get('m')!.y).toBe(0); expect(Math.hypot(drop.get('m')!.x, drop.get('m')!.z)).toBeGreaterThan(0.3);
    expect(settle([surf('m', 0, 0), d], room).size).toBe(0);
  });
  it('puts everything back inside after the room got smaller, and touches nothing else', () => {
    const all = [snapToWall(obj('door', 'door', 0, -3, 1, 0.08), room), desk('d', 3, 2), surf('m', 3.2, 2), obj('r', 'rack', -1, 0, 0.6, 1), obj('r2', 'rack', 3.6, -1, 0.6, 1)];
    const small: RoomDims = { w: 5, d: 4 }, r = refit(all, small);
    expect(r.stuck).toEqual([]); expect(r.moved.sort()).toEqual(['d', 'door', 'm', 'r2']);
    for (const o of r.objs) { expect(fitsInside(o, small), o.id).toBe(true); expect(collision(o, r.objs), o.id).toBeNull(); }
    const at = (id: string) => r.objs.find(o => o.id === id)!;
    expect(at('door').z).toBeCloseTo(-1.95, 1); expect(at('m').y).toBeCloseTo(0.74); expect(at('m').x - at('d').x).toBeCloseTo(0.2);
    expect(refit(all, room).moved).toEqual([]);
    expect(refit([obj('big', 'rack', 0, 0, 6, 1)], small).stuck).toEqual(['big']);
  });
  it('random moves never end inside something', () => {
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const r: RoomDims = { ...room, areas: [meeting] };
    let all: LayoutObj[] = [snapToWall(obj('door', 'door', 2, 3, 1, 0.08), r)];
    for (let i = 0; i < 10; i++) { const s = findFreeSpot(obj(`o${i}`, 'cabinet', 0, 0, 0.4 + rnd(), 0.4 + rnd() * 0.6, 1, rnd() * 6.3), all, r, (rnd() - 0.5) * 8, (rnd() - 0.5) * 6); if (s) all.push(s); }
    let ok = 0;
    for (let i = 0; i < 400; i++) {
      const o = all[1 + Math.floor(rnd() * (all.length - 1))], p = resolvePlacement({ ...o, rotation_y: o.rotation_y + (rnd() - 0.5) }, (rnd() - 0.5) * 9, (rnd() - 0.5) * 7, all, r, true);
      if (!p.ok) continue;
      ok++; all = all.map(q => (q.id === o.id ? p.obj : q));
      expect(collision(p.obj, all)).toBeNull(); expect(fitsInside(p.obj, r)).toBe(true); expect(inPartition(p.obj, r)).toBe(false);
    }
    expect(ok).toBeGreaterThan(200);
  });
});
