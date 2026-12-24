import type { Device, RoomObject, Sensor } from './types';
import type { Risk } from '../three/RoomScene';

const NOT_EQUIPMENT = new Set(['door', 'window', 'pillar']);
/** Catalogue pieces that are part of the building or lie flat on the floor: nothing there can be "at risk". */
const BUILDING_ITEM = /^(column-|fix-(column|post|pier|stair|platform|ramp|balustrade|railing|glasswall|partition|wall|door))/;
const canBeAtRisk = (o: SceneObj) => !NOT_EQUIPMENT.has(o.kind)
  && !(o.kind === 'item' && (Number(o.height_m ?? 1) <= 0.05 || BUILDING_ITEM.test(String(o.props?.item ?? ''))));
/** Footprint (rotated with the object) grown by `m` metres contains the point; hanging things only count within reach of the sensor. */
function isNextTo(o: SceneObj, x: number, y: number, z: number, m: number) {
  const dx = x - Number(o.x), dz = z - Number(o.z), a = Number(o.rotation_y ?? 0), c = Math.cos(a), s = Math.sin(a);
  if (Number(o.y ?? 0) > y + 1.5) return false;
  return Math.abs(dx * c - dz * s) <= Number(o.width_m ?? 0.6) / 2 + m && Math.abs(dx * s + dz * c) <= Number(o.depth_m ?? 0.6) / 2 + m;
}
const dist = (ax: number, az: number, bx: number, bz: number) => Math.hypot(ax - bx, az - bz);

/**
 * What the 3D room should show from live readings:
 *  - openDoors: for each door sensor reading "open", the door object nearest to its device (or every door of the
 *    room if the device is not placed yet);
 *  - risk: for each sensor in warning/critical, the equipment or furniture the device sits on or next to (footprint + 0.5 m,
 *    otherwise the nearest one within 1.5 m). A door sensor alert marks the door itself.
 */
type SceneObj = Pick<RoomObject, 'id' | 'kind' | 'x' | 'z' | 'width_m' | 'depth_m'> & Partial<Pick<RoomObject, 'y' | 'rotation_y' | 'height_m' | 'props'>>;
export function sceneState(devices: Device[], sensors: Sensor[], objects: SceneObj[]) {
  const doors = objects.filter(o => o.kind === 'door');
  const equipment = objects.filter(canBeAtRisk);
  const openDoors = new Set<string>();
  const risk: Record<string, Risk> = {};
  const mark = (id: string, level: Risk) => { if (risk[id] !== 'critical') risk[id] = level; };
  const nearestDoor = (d: Device) => doors.reduce<SceneObj | null>((best, o) =>
    !best || dist(Number(o.x), Number(o.z), Number(d.pos_x), Number(d.pos_z)) < dist(Number(best.x), Number(best.z), Number(d.pos_x), Number(d.pos_z)) ? o : best, null);

  for (const d of devices) {
    const own = sensors.filter(s => s.device_id === d.id && s.enabled);
    const door = own.find(s => s.metric === 'door');
    const doorTargets = d.placed ? [nearestDoor(d)].filter(Boolean) as SceneObj[] : doors;
    if (door?.last_value === 1) for (const o of doorTargets) openDoors.add(o.id);
    for (const s of own) {
      if (s.severity !== 'warning' && s.severity !== 'critical') continue;
      if (s.metric === 'door') { for (const o of doorTargets) mark(o.id, s.severity); continue; }
      if (!d.placed) continue;
      const x = Number(d.pos_x), z = Number(d.pos_z);
      const near = equipment.filter(o => isNextTo(o, x, Number(d.pos_y ?? 1), z, 0.5));
      if (near.length) { for (const o of near) mark(o.id, s.severity); continue; }
      const nearest = equipment.filter(o => isNextTo(o, x, Number(d.pos_y ?? 1), z, 1.5)).map(o => ({ o, k: dist(Number(o.x), Number(o.z), x, z) })).sort((a, b) => a.k - b.k)[0];
      if (nearest) mark(nearest.o.id, s.severity);
    }
  }
  return { openDoors: [...openDoors], risk };
}
