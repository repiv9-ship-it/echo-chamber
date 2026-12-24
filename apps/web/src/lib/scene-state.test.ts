import { describe, expect, it } from 'vitest';
import { sceneState } from './scene-state';
import type { Device, Sensor } from './types';

const dev = (over: Partial<Device>): Device => ({ id: 'd1', placed: true, pos_x: 0, pos_y: 1, pos_z: 0, room_id: 'r1', ...over } as Device);
const sensor = (metric: string, value: number | null, severity: Sensor['severity'] = 'normal'): Sensor =>
  ({ id: `s-${metric}`, device_id: 'd1', metric, enabled: true, last_value: value, severity } as Sensor);
const objects = [
  { id: 'rack', kind: 'rack' as const, x: 0.2, z: 0, width_m: 0.6, depth_m: 1.07 },
  { id: 'far-rack', kind: 'rack' as const, x: 4, z: 3, width_m: 0.6, depth_m: 1.07 },
  { id: 'door-near', kind: 'door' as const, x: 1, z: -2, width_m: 1, depth_m: 0.08 },
  { id: 'door-far', kind: 'door' as const, x: -5, z: 4, width_m: 1, depth_m: 0.08 }
];

describe('3D live state', () => {
  it('opens the door nearest to a device whose door sensor reads open', () => {
    expect(sceneState([dev({})], [sensor('door', 1)], objects).openDoors).toEqual(['door-near']);
    expect(sceneState([dev({})], [sensor('door', 0)], objects).openDoors).toEqual([]);
  });
  it('opens every door when the device is not placed', () => {
    expect(sceneState([dev({ placed: false })], [sensor('door', 1)], objects).openDoors.sort()).toEqual(['door-far', 'door-near']);
  });
  it('marks the equipment next to a critical temperature sensor red, not the far rack', () => {
    const { risk } = sceneState([dev({})], [sensor('temp', 36, 'critical')], objects);
    expect(risk).toEqual({ rack: 'critical' });
  });
  it('marks the door itself for a door alert, and critical wins over warning', () => {
    const { risk } = sceneState([dev({})], [sensor('door', 1, 'warning'), sensor('temp', 29, 'warning'), sensor('gas', 70, 'critical')], objects);
    expect(risk).toEqual({ 'door-near': 'warning', rack: 'critical' });
  });
  it('marks catalogue furniture too, following its rotation, but not rugs, columns or things far above', () => {
    const item = (id: string, over: object) => ({ id, kind: 'item' as const, x: 0, y: 0, z: 0, rotation_y: 0, width_m: 1, depth_m: 1, height_m: 1, props: { item: id }, ...over });
    const hot = (objs: Parameters<typeof sceneState>[2]) => sceneState([dev({ pos_x: 0, pos_y: 0.8, pos_z: 1.4 })], [sensor('temp', 36, 'critical')], objs).risk;
    expect(hot([item('sofa-3', {}), item('rug-rect-300', { width_m: 3, depth_m: 3, height_m: 0.02 }), item('fix-column-square-40', { z: 1.2 }), item('fix-fan-ceiling', { y: 2.5, z: 1.4 })])).toEqual({ 'sofa-3': 'critical' });
    const bench = { width_m: 2.4, depth_m: 0.4 };
    expect(hot([item('near', {}), item('long', { ...bench, x: 1 }), item('long-turned', { ...bench, rotation_y: Math.PI / 2 })])).toEqual({ 'long-turned': 'critical' });
  });
});
