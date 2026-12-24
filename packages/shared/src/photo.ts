/**
 * Room photos → room draft: the closed vocabulary the vision model may answer with, and the shape of its answer.
 * The server validates against this list; the web app maps each type to a 3D model.
 */
export const PHOTO_TYPES = {
  door: 'door', window: 'window (the glass opening in a wall)', glass_wall: 'wall of glass panes from floor to ceiling (one entry for all its panes)', pillar: 'structural column or pillar',
  rack: 'server or network rack, tall cabinet with IT equipment', ups: 'UPS / battery backup unit', cooling: 'floor-standing server-room cooling unit (CRAC)',
  ac_wall: 'air conditioner on the wall', ac_ceiling: 'air-conditioning cassette in the ceiling', radiator: 'radiator', extinguisher: 'fire extinguisher', electrical_panel: 'electrical panel',
  desk: 'desk (table for one person to work at)', office_chair: 'office chair on wheels', chair: 'ordinary chair with legs', armchair: 'armchair', stool: 'stool',
  meeting_table: 'large rectangular or oval table', round_table: 'round table', coffee_table: 'low table', sofa: 'sofa or couch', bench: 'bench', bed: 'bed',
  cabinet: 'low cabinet, sideboard or credenza', tall_cabinet: 'tall closed cabinet or wardrobe', drawers: 'filing cabinet or drawer unit', bookcase: 'bookcase or open shelving', lockers: 'lockers',
  monitor: 'computer monitor on a desk', laptop: 'laptop on a table', tv: 'TV or display on a wall', tv_stand: 'TV or display on a stand', printer: 'large printer or copier', projector_screen: 'projection screen',
  whiteboard: 'whiteboard on a wall', whiteboard_wheels: 'whiteboard on wheels', picture: 'picture or poster in a frame',
  fridge: 'fridge', kitchen_counter: 'kitchen counter or base cabinets', kitchen_sink: 'kitchen counter with sink', water_cooler: 'water cooler', vending_machine: 'vending machine', coffee_machine: 'coffee machine',
  plant: 'plant on the floor', floor_lamp: 'floor lamp', ceiling_fan: 'ceiling fan', bin: 'waste bin', coat_stand: 'coat stand'
} as const;
export type PhotoType = keyof typeof PHOTO_TYPES;
export const PHOTO_FLOORS = ['raised-floor', 'carpet-grey', 'carpet-blue', 'carpet-green', 'carpet-sand', 'oak', 'walnut', 'ash', 'concrete', 'terrazzo', 'tile', 'tile-dark', 'cork', 'rubber'] as const;
export type PhotoFloor = typeof PHOTO_FLOORS[number];
export const PHOTO_FACING = ['camera', 'away', 'left', 'right'] as const;

/** One thing seen in one photo. Coordinates are 0..1000 across the picture (x to the right, y down). */
export interface PhotoItem { type: PhotoType; box: [number, number, number, number]; confidence: number; facing?: typeof PHOTO_FACING[number] }
export interface PhotoScan {
  items: PhotoItem[];
  /** Where the wall facing the camera meets the side walls, the floor and the ceiling; null when not visible. */
  farWall: { left: number | null; right: number | null; floor: number | null; ceiling: number | null };
  floor: PhotoFloor | null;
  isRoom: boolean;
}

const num = (v: unknown): number | null => { const n = typeof v === 'string' ? Number(v) : v; return typeof n === 'number' && Number.isFinite(n) ? n : null; };
const coord = (v: unknown) => { const n = num(v); return n === null || n < -20 || n > 1020 ? null : Math.min(1000, Math.max(0, n)); };

/** Accepts only what fits the vocabulary and the picture; anything else in the model's answer is dropped. Null if it isn't an answer at all. */
export function parsePhotoScan(raw: unknown): PhotoScan | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.items)) return null;
  const items: PhotoItem[] = [];
  for (const it of r.items.slice(0, 60)) {
    if (!it || typeof it !== 'object') continue;
    const o = it as Record<string, unknown>;
    if (typeof o.type !== 'string' || !Object.hasOwn(PHOTO_TYPES, o.type) || !Array.isArray(o.box) || o.box.length !== 4) continue;
    const b = o.box.map(coord);
    if (b.some(v => v === null)) continue;
    const [x1, y1, x2, y2] = b as number[];
    const box: PhotoItem['box'] = [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
    if (box[2] - box[0] < 4 || box[3] - box[1] < 4) continue;
    const facing = PHOTO_FACING.find(f => f === o.facing);
    // the same thing listed twice in one picture
    if (items.some(p => p.type === o.type && iou(p.box, box) > 0.7)) continue;
    items.push({ type: o.type as PhotoType, box, confidence: Math.min(1, Math.max(0, num(o.confidence) ?? 0.6)), ...(facing ? { facing } : {}) });
  }
  const w = (r.far_wall && typeof r.far_wall === 'object' ? r.far_wall : {}) as Record<string, unknown>;
  return {
    items, isRoom: r.is_room !== false,
    farWall: { left: coord(w.left_x), right: coord(w.right_x), floor: coord(w.floor_y), ceiling: coord(w.ceiling_y) },
    floor: PHOTO_FLOORS.find(f => f === r.floor) ?? null
  };
}
function iou(a: number[], b: number[]) {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0;
  const area = (r: number[]) => (r[2] - r[0]) * (r[3] - r[1]);
  return (w * h) / (area(a) + area(b) - w * h);
}
