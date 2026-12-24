import type { ObjectKind, RoomObject } from './types';
import type { LayoutObj, Mount } from './layout';

export const OBJECT_DEFAULTS: Record<ObjectKind, { w: number; d: number; h: number; label: string }> = {
  rack: { w: 0.6, d: 1.07, h: 2.0, label: 'Server rack' },
  server: { w: 0.48, d: 0.75, h: 0.18, label: 'Server' },
  network: { w: 0.48, d: 0.35, h: 0.09, label: 'Network switch' },
  workstation: { w: 1.4, d: 0.75, h: 0.75, label: 'Workstation' },
  desk: { w: 1.6, d: 0.8, h: 0.74, label: 'Desk' },
  door: { w: 1.0, d: 0.08, h: 2.1, label: 'Door' },
  window: { w: 1.6, d: 0.06, h: 1.2, label: 'Window' },
  cooling: { w: 0.9, d: 0.9, h: 1.9, label: 'Cooling unit' },
  ups: { w: 0.6, d: 0.9, h: 1.2, label: 'UPS' },
  cabinet: { w: 0.8, d: 0.6, h: 1.4, label: 'Cabinet' },
  pillar: { w: 0.4, d: 0.4, h: 3.0, label: 'Pillar' },
  item: { w: 0.5, d: 0.5, h: 0.5, label: 'Item' }
};

/** A saved object as the placement rules see it. */
export const asLayout = (o: Pick<RoomObject, 'id' | 'kind' | 'x' | 'y' | 'z' | 'rotation_y' | 'width_m' | 'depth_m' | 'height_m' | 'props'>): LayoutObj => {
  const def = OBJECT_DEFAULTS[o.kind];
  const item = o.kind === 'item';
  const surface = item ? (typeof o.props?.surface === 'number' ? o.props.surface : null) : o.kind === 'desk' || o.kind === 'workstation' ? Number(o.height_m ?? def.h) : null;
  return { id: o.id, kind: o.kind, x: Number(o.x), y: Number(o.y), z: Number(o.z), rotation_y: Number(o.rotation_y),
    width_m: Number(o.width_m ?? def.w), depth_m: Number(o.depth_m ?? def.d), height_m: Number(o.height_m ?? def.h),
    mount: item ? ((o.props?.mount as Mount) ?? 'floor') : undefined, surface };
};
