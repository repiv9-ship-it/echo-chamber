import { describe, expect, it } from 'vitest';
import { boundsOf, centroid, cleanPlan, inside, offsetPolygon, outlineOf, polygonArea, signedArea, wallsOf, type Area, type Pt } from './plan';
import { resolvePlacement, snapToWall, type LayoutObj, type RoomDims } from './layout';

const L: Pt[] = [[-3, -2], [3, -2], [3, 0], [0, 0], [0, 2], [-3, 2]];        // 6 x 4 with the front-right quarter cut out
const obj = (o: Partial<LayoutObj>): LayoutObj => ({ id: 'o', kind: 'rack', x: 0, y: 0, z: 0, rotation_y: 0, width_m: 0.6, depth_m: 0.6, height_m: 2, ...o });

describe('room plan geometry', () => {
  it('uses the width x depth rectangle when nothing is drawn, always counter-clockwise', () => {
    const r = outlineOf({}, 6, 4);
    expect(r).toEqual([[-3, -2], [3, -2], [3, 2], [-3, 2]]);
    expect(signedArea(r)).toBeGreaterThan(0);
    const cw = outlineOf({ outline: [...L].reverse() }, 0, 0);
    expect(signedArea(cw)).toBeGreaterThan(0);
    expect(polygonArea(cw)).toBeCloseTo(18);
  });

  it('point-in-polygon follows the drawn shape (the cut-out corner is outside)', () => {
    expect(inside([-1, 1], L)).toBe(true);
    expect(inside([1.5, -1], L)).toBe(true);
    expect(inside([1.5, 1], L)).toBe(false);
    expect(inside([3, -1], L)).toBe(true);           // on an edge counts as inside
  });

  it('wall normals point into the room, and area walls follow the area type', () => {
    const walls = wallsOf(outlineOf({ outline: L }, 0, 0));
    expect(walls).toHaveLength(6);
    for (const w of walls) {
      const mx = (w.a[0] + w.b[0]) / 2 + w.nx * 0.05, mz = (w.a[1] + w.b[1]) / 2 + w.nz * 0.05;
      expect(inside([mx, mz], L)).toBe(true);
    }
    const areas: Area[] = [
      { id: 'm', name: 'Meeting', type: 'meeting', pts: [[-3, -2], [-1, -2], [-1, 0], [-3, 0]] },   // glass by type
      { id: 'z', name: 'Cold aisle', type: 'zone', pts: [[0, -2], [1, -2], [1, -1], [0, -1]] },     // no walls
      { id: 's', name: 'Store', type: 'zone', wall: 'solid', pts: [[-3, 1], [-2, 1], [-2, 2], [-3, 2]] }
    ];
    const all = wallsOf(outlineOf({ outline: L }, 0, 0), areas);
    expect(all.filter(w => w.areaId === 'm').every(w => w.style === 'glass')).toBe(true);
    expect(all.some(w => w.areaId === 'z')).toBe(false);
    expect(all.filter(w => w.areaId === 's')).toHaveLength(4);
  });

  it('bounds, centroid and offset outline', () => {
    expect(boundsOf(L)).toEqual({ w: 6, d: 4 });
    expect(boundsOf([[0, 0], [1, 0], [1, 1]])).toEqual({ w: 2, d: 2 });     // at least 2 m (database minimum)
    const [cx, cz] = centroid([[0, 0], [2, 0], [2, 2], [0, 2]]);
    expect(cx).toBeCloseTo(1); expect(cz).toBeCloseTo(1);
    const out = offsetPolygon(outlineOf({}, 4, 4), 0.5);
    expect(polygonArea(out)).toBeCloseTo(25);
  });

  it('cleans plans for storage (1 cm, limited corners and areas)', () => {
    const c = cleanPlan({ outline: [[0.123456, 0], [1, 0.0049], [1, 1]], areas: [{ id: 'a', name: 'x'.repeat(90), type: 'zone', pts: [[0, 0], [1, 0], [1, 1]] }, { id: 'b', name: 'bad', type: 'zone', pts: [[0, 0]] }] });
    expect(c.outline![0]).toEqual([0.12, 0]);
    expect(c.areas).toHaveLength(1);
    expect(c.areas![0].name).toHaveLength(60);
    expect(cleanPlan({ outline: Array.from({ length: 80 }, (_, i) => [Math.cos(i), Math.sin(i)] as Pt) }).outline).toHaveLength(64);
  });
});

describe('layout rules in drawn rooms', () => {
  const room: RoomDims = { w: 6, d: 4, h: 3, outline: L };

  it('keeps objects out of the cut-out corner of an L-shaped room', () => {
    const r = resolvePlacement(obj({}), 1.5, 1, [], room);
    expect(r.ok).toBe(false);
    expect(r.outside).toBe(true);
    expect(resolvePlacement(obj({}), -1.5, 1, [], room).ok).toBe(true);
  });

  it('snaps a door to the inner corner walls of the L, facing into the room', () => {
    const door = obj({ kind: 'door', width_m: 1, depth_m: 0.08, height_m: 2.1 });
    const s = snapToWall({ ...door, x: 1.5, z: 0.3 }, room);           // just outside the edge (0,0)-(3,0)
    expect(s.z).toBeCloseTo(-0.05, 1);                               // pulled inside, against the wall
    expect(Math.abs(Math.cos(s.rotation_y) + 1)).toBeLessThan(1e-3);   // faces -z (into the room)
  });

  it('puts doors inside area partitions, facing the side they were dropped on', () => {
    const areas: Area[] = [{ id: 's', name: 'Store', type: 'zone', wall: 'solid', pts: [[-3, -2], [-1, -2], [-1, 0], [-3, 0]] }];
    const door = obj({ kind: 'door', width_m: 0.9, depth_m: 0.08, height_m: 2.1 });
    const s = snapToWall({ ...door, x: -0.8, z: -1 }, { ...room, areas });  // near the partition x = -1, on its outer side
    expect(s.x).toBeCloseTo(-1);
    expect(Math.sin(s.rotation_y)).toBeCloseTo(1);                    // faces +x, the side it was dropped on
  });

  it('stands table-top items on the furniture under them, hangs ceiling items from the ceiling', () => {
    const desk = obj({ id: 'desk', kind: 'desk', width_m: 1.6, depth_m: 0.8, height_m: 0.74, surface: 0.74, x: -1.5, z: -1 });
    const monitor = obj({ id: 'm', kind: 'item', width_m: 0.56, depth_m: 0.2, height_m: 0.45, mount: 'surface' });
    const r = resolvePlacement(monitor, -1.5, -1, [desk], room);
    expect(r.ok).toBe(true);
    expect(r.obj.y).toBeCloseTo(0.74);
    const lamp = obj({ id: 'l', kind: 'item', width_m: 0.4, depth_m: 0.4, height_m: 0.7, mount: 'ceiling' });
    const c = resolvePlacement(lamp, -1.5, -1, [desk], room);
    expect(c.obj.y).toBeCloseTo(2.3);
    expect(c.ok).toBe(true);                                          // above the desk, no collision
    const chair = obj({ id: 'c', kind: 'item', width_m: 0.6, depth_m: 0.6, height_m: 1, mount: 'floor' });
    expect(resolvePlacement(chair, -1.5, -1, [desk], room).ok).toBe(false);
  });
});
