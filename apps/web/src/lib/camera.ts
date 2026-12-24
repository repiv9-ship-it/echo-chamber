/**
 * Where each room photo was taken from, and with which lens.
 *
 * One pinhole camera model for every photo, fitted to all photos together by least squares. Known: which wall each photo
 * faces, how people hold a phone, how high doors and ceilings are. Measured in the pictures: where the far wall meets the
 * floor, the ceiling and the side walls. Unknown and solved for: zoom, tilt and turn of each photo, where exactly the
 * person stood, and the room's size when nobody measured it. The spread of the solution gives an honest error range.
 *
 * Plan coordinates in metres, x to the right, z towards the bottom of the plan, y up. Picture coordinates 0..1000.
 */
import type { PhotoScan } from '@echo/shared';

export type V2 = [number, number];
export type PhotoView = `wall-${1 | 2 | 3 | 4}` | `corner-${1 | 2 | 3 | 4}`;
/** focal: focal length ÷ longest side of the picture, when the file says so (EXIF). */
export interface ScannedPhoto { view: PhotoView; width: number; height: number; scan: PhotoScan; focal?: number }
export interface Pose { at: V2; dir: V2; right: V2; dist: number; wall: number | null }
/** f in pixels; tilt: looking down (rad). dir: the horizontal direction the lens points to. */
export interface Camera { at: V2; eye: number; dir: V2; right: V2; f: number; tilt: number; width: number; height: number }
export interface RoomSize { w: number; d: number; h: number }
export interface Fit { cameras: Camera[]; room: RoomSize;
  /** 95 % range of the room size, in metres */
  err: { w: number; d: number }; }

const EYE = 1.5, BACK = 0.3, DOOR = 2.07, PHONE = 0.73;     // m, m, m, focal length of an ordinary phone main camera

export function poseOf(view: PhotoView, w: number, d: number): Pose {
  const n = Number(view.slice(-1)) - 1;
  const mk = (at: V2, dir: V2, dist: number, wall: number | null): Pose => ({ at, dir, right: [-dir[1], dir[0]], dist, wall });
  if (view.startsWith('wall')) {
    // wall 1 is the top of the plan, then clockwise: right, bottom, left
    const dir = ([[0, -1], [1, 0], [0, 1], [-1, 0]] as V2[])[n], len = n % 2 ? w : d;
    return mk([-dir[0] * (w / 2 - BACK), -dir[1] * (d / 2 - BACK)], dir, len - BACK, n % 2 ? d : w);
  }
  // corner n is to the right of wall n: between walls n and n+1. The photo looks at it from the opposite corner.
  const c = ([[1, -1], [1, 1], [-1, 1], [-1, -1]] as V2[])[n];
  const at: V2 = [-c[0] * (w / 2 - BACK), -c[1] * (d / 2 - BACK)], to: V2 = [c[0] * w / 2 - at[0], c[1] * d / 2 - at[1]], L = Math.hypot(...to);
  return mk(at, [to[0] / L, to[1] / L], L, null);
}

/** Direction of what is seen at (x, y): horizontal part in plan coordinates, `up` its rise. Not normalised. */
export function rayAt(c: Camera, x: number, y: number): { h: V2; up: number } {
  const u = ((x - 500) / 1000) * c.width / c.f, v = ((y - 500) / 1000) * c.height / c.f, s = Math.sin(c.tilt), k = Math.cos(c.tilt);
  const fwd = k - v * s;
  return { h: [c.dir[0] * fwd + c.right[0] * u, c.dir[1] * fwd + c.right[1] * u], up: -(s + v * k) };
}
/** Where a point of the room appears in the picture; depth ≤ 0: behind the camera. */
export function project(c: Camera, x: number, z: number, y: number): { x: number; y: number; depth: number } {
  const dx = x - c.at[0], dz = z - c.at[1], fwd = dx * c.dir[0] + dz * c.dir[1], lat = dx * c.right[0] + dz * c.right[1], up = y - c.eye;
  const s = Math.sin(c.tilt), k = Math.cos(c.tilt), depth = fwd * k - up * s, q = Math.max(depth, 0.05);
  return { x: 500 + (lat * c.f / q / c.width) * 1000, y: 500 + ((-fwd * s - up * k) * c.f / q / c.height) * 1000, depth };
}

/** Solves A·x = b (b may have several columns); null if there is no single solution. */
function solve(A: number[][], b: number[][]): number[][] | null {
  const n = A.length, M = A.map((r, i) => [...r, ...b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const k = M[r][c] / M[c][c];
      if (k) for (let j = c; j < M[r].length; j++) M[r][j] -= k * M[c][j];
    }
  }
  return M.map((r, i) => r.slice(n).map(v => v / r[i]));
}
/** Levenberg–Marquardt with numeric derivatives. Residuals are in standard deviations, so (JᵀJ)⁻¹ is the covariance. */
function leastSquares(fn: (p: number[]) => number[], start: number[]): { p: number[]; sd: number[] } {
  const cost = (r: number[]) => r.reduce((n, v) => n + v * v, 0), n = start.length;
  let p = start, r = fn(p), c = cost(r), lambda = 1e-2, H: number[][] = [];
  const normal = () => {
    const J = p.map((v, i) => { const q = [...p]; q[i] = v + 1e-5; const s = fn(q); return s.map((x, k) => (x - r[k]) / 1e-5); });
    H = J.map(a => J.map(b => a.reduce((t, v, k) => t + v * b[k], 0)));
    return J.map(a => [-a.reduce((t, v, k) => t + v * r[k], 0)]);
  };
  for (let it = 0; it < 40; it++) {
    const g = normal();
    let better = false;
    for (let k = 0; k < 8 && !better; k++) {
      const step = solve(H.map((row, i) => row.map((v, j) => (i === j ? v * (1 + lambda) + 1e-9 : v))), g);
      const q = step && p.map((v, i) => v + step[i][0]), rq = q && fn(q), cq = rq ? cost(rq) : Infinity;
      if (q && rq && cq < c) { better = true; const gain = c - cq; p = q; r = rq; c = cq; lambda = Math.max(1e-7, lambda / 5); if (gain < 1e-7) it = 99; } else lambda *= 6;
    }
    if (!better) break;
  }
  normal();
  const cov = solve(H.map((row, i) => row.map((v, j) => (i === j ? v + 1e-9 : v))), H.map((_, i) => H.map((__, j) => (i === j ? 1 : 0))));
  return { p, sd: Array.from({ length: n }, (_, i) => Math.sqrt(Math.max(0, cov?.[i][i] ?? 1))) };
}

/** The far wall as seen in one photo, without what lies on the picture's edge (that is where the picture ends, not the wall). */
const visible = (v: number | null): v is number => v !== null && v > 6 && v < 994;

/**
 * Fits all photos at once. measured: the size of `room` was measured, only small corrections are allowed; otherwise it
 * is worked out from the pictures and `room` is just where the search starts.
 */
export function fitCameras(photos: ScannedPhoto[], room: RoomSize, measured: boolean): Fit {
  const SHARED = 3, EACH = 6;       // [log w, log d, h] then per photo [log f, turn, tilt, eye, back, side]
  const start = [Math.log(room.w), Math.log(room.d), room.h];
  for (const p of photos) start.push(Math.log(p.focal ?? PHONE), 0, 0.1, EYE, 0, 0);
  const camera = (q: number[], i: number): Camera => {
    const p = photos[i], pose = poseOf(p.view, Math.exp(q[0]), Math.exp(q[1])), [lf, turn, tilt, eye, back, side] = q.slice(SHARED + i * EACH, SHARED + (i + 1) * EACH);
    // turn > 0: pointing left of the middle, so everything appears further right
    const c = Math.cos(turn), s = Math.sin(turn), dir: V2 = [pose.dir[0] * c - pose.right[0] * s, pose.dir[1] * c - pose.right[1] * s];
    return { at: [pose.at[0] - pose.dir[0] * back + pose.right[0] * side, pose.at[1] - pose.dir[1] * back + pose.right[1] * side], eye, dir, right: [-dir[1], dir[0]], f: Math.exp(lf) * Math.max(p.width, p.height), tilt, width: p.width, height: p.height };
  };
  const soft = (v: number) => (Math.abs(v) <= 2.5 ? v : Math.sign(v) * (2.5 + Math.log(Math.abs(v) - 1.5)));   // a misread line must not bend everything
  const residuals = (q: number[]) => {
    const w = Math.exp(q[0]), d = Math.exp(q[1]), h = q[2], out: number[] = [];
    out.push((q[0] - (measured ? start[0] : Math.log(5.5))) / (measured ? 0.01 : 0.6), (q[1] - (measured ? start[1] : Math.log(5.5))) / (measured ? 0.01 : 0.6), (h - room.h) / (measured ? 0.1 : 0.25));
    photos.forEach((p, i) => {
      const c = camera(q, i), pose = poseOf(p.view, w, d), [lf, turn, tilt, eye, back, side] = q.slice(SHARED + i * EACH, SHARED + (i + 1) * EACH), k = SHARED + i * EACH;
      out.push((lf - Math.log(p.focal ?? PHONE)) / (p.focal ? 0.05 : 0.3), turn / 0.25, (tilt - 0.1) / 0.2, (eye - EYE) / 0.1, back / 0.35, side / 0.5);
      // photos of one session come from the same phone
      if (i && !p.focal && !photos[0].focal) out.push((q[k] - q[SHARED]) / 0.12);
      const on = (t: number, y: number) => {
        const n = Number(p.view.slice(-1)) - 1;
        if (pose.wall === null) { const s = ([[1, -1], [1, 1], [-1, 1], [-1, -1]] as V2[])[n]; return project(c, s[0] * w / 2, s[1] * d / 2, y); }
        const mid: V2 = [pose.dir[0] * w / 2, pose.dir[1] * d / 2];
        return project(c, mid[0] + pose.right[0] * pose.wall / 2 * t, mid[1] + pose.right[1] * pose.wall / 2 * t, y);
      };
      const { left, right, floor, ceiling } = p.scan.farWall, px = 14;
      if (pose.wall === null) { const x = [left, right].filter(visible); if (x.length) out.push(soft((on(0, 1.35).x - x.reduce((a, b) => a + b, 0) / x.length) / px)); }
      else { if (visible(left)) out.push(soft((on(-1, 1.35).x - left) / px)); if (visible(right)) out.push(soft((on(1, 1.35).x - right) / px)); }
      if (visible(floor)) out.push(soft((on(0, 0).y - floor) / px));
      if (visible(ceiling)) out.push(soft((on(0, h).y - ceiling) / px));
      // doors are about the same height everywhere: that gives the scale
      for (const it of p.scan.items) {
        const [x1, y1, x2, y2] = it.box;
        if (it.type !== 'door' || it.confidence < 0.6 || x1 < 8 || x2 > 992 || y1 < 12 || y2 > 975 || (x2 - x1) * p.width > (y2 - y1) * p.height) continue;
        const foot = rayAt(c, (x1 + x2) / 2, y2), head = rayAt(c, (x1 + x2) / 2, y1);
        const dist = foot.up < -0.02 ? (eye / -foot.up) * Math.hypot(...foot.h) : 30;
        out.push(soft((eye + (head.up / Math.hypot(...head.h)) * dist - DOOR) / 0.12));
      }
    });
    return out;
  };
  const { p, sd } = leastSquares(residuals, start), size = { w: Math.exp(p[0]), d: Math.exp(p[1]), h: p[2] };
  const done = measured ? room : size;
  return { cameras: photos.map((_, i) => camera(measured ? [start[0], start[1], ...p.slice(2)] : p, i)), room: done, err: { w: 2 * sd[0] * size.w, d: 2 * sd[1] * size.d } };
}

/** Focal length ÷ longest side from a JPEG's EXIF block ("35 mm equivalent"), or undefined. Nothing else is read. */
export function exifFocal(buf: ArrayBuffer): number | undefined {
  try {
    const v = new DataView(buf);
    if (v.getUint16(0) !== 0xffd8) return undefined;
    for (let o = 2; o + 4 < v.byteLength;) {
      const m = v.getUint16(o), len = v.getUint16(o + 2);
      if ((m & 0xff00) !== 0xff00 || m === 0xffda) return undefined;
      if (m === 0xffe1 && v.getUint32(o + 4) === 0x45786966) {
        const t = o + 10, le = v.getUint16(t) === 0x4949, u16 = (p: number) => v.getUint16(t + p, le), u32 = (p: number) => v.getUint32(t + p, le);
        const find = (dir: number, tag: number) => { for (let i = 0, n = u16(dir); i < n; i++) if (u16(dir + 2 + i * 12) === tag) return dir + 2 + i * 12 + 8; return null; };
        const sub = find(u32(4), 0x8769), f = sub !== null ? find(u32(sub), 0xa405) : null, mm = f !== null ? u16(f) : 0;
        // equivalent by diagonal: 43.27 mm for 36 × 24; phone pictures are 4:3, so their diagonal is 1.25 × the long side
        return mm >= 10 && mm <= 300 ? (mm * 1.25) / 43.27 : undefined;
      }
      o += 2 + len;
    }
  } catch { /* cut off or damaged: no focal length */ }
  return undefined;
}
