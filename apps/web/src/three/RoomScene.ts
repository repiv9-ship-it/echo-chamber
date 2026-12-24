/**
 * Interactive 3D room (three.js). Coordinates are metres, origin at the room centre on the floor,
 * x = width axis, z = depth axis, y = up. Renders on demand (no continuous loop) unless something animates.
 */
import { OBJECT_DEFAULTS } from '../lib/objects';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { ObjectKind } from '../lib/types';
import { token } from '../lib/theme';
import { kitItem, kitNow, loadKit } from './catalog';
import { areaAccent, areaFloor, centroid, FLOOR_FINISHES, offsetPolygon, outlineOf, polygonArea, segDist, wallsOf, type FloorKey, type Pt, type RoomPlan } from '../lib/plan';
import type { KitItem } from './vendor/officeKit.js';

export type Status = 'normal' | 'warning' | 'critical' | 'offline';
export interface SceneDevice { id: string; name: string; status: Status; x: number; y: number; z: number; rotation: number; placed: boolean }
export interface SceneObject { id: string; kind: ObjectKind; label: string | null; x: number; y: number; z: number; rotation: number; w?: number | null; d?: number | null; h?: number | null; item?: string | null }
/** A saved room object as the scene draws it. */
export const toSceneObject = (o: { id: string; kind: ObjectKind; label: string | null; x: number; y: number; z: number; rotation_y: number; width_m: number | null; depth_m: number | null; height_m: number | null; props?: Record<string, unknown> | null }): SceneObject =>
  ({ id: o.id, kind: o.kind, label: o.label, x: o.x, y: o.y, z: o.z, rotation: o.rotation_y, w: o.width_m, d: o.depth_m, h: o.height_m, item: typeof o.props?.item === 'string' ? o.props.item : null });
export type Mode = 'view' | 'place' | 'layout';
export interface Hit { x: number; y: number; z: number }
export type Risk = 'warning' | 'critical';

const STATUS_COLOR: Record<Status, number> = { normal: 0x4ade80, warning: 0xfbbf24, critical: 0xf87171, offline: 0x7c8593 };
export { OBJECT_DEFAULTS } from '../lib/objects';

/** Surface finishes: procedural grain added in the shader (no texture downloads). */
type Finish = 'matte' | 'wood' | 'fabric' | 'leather';
type Extra = Partial<THREE.MeshStandardMaterialParameters> & { finish?: Finish };

/** Cheap 3D value noise used by the finishes. */
const NOISE_GLSL = `
float eh3(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float evn3(vec3 x){
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(eh3(i), eh3(i + vec3(1,0,0)), f.x), mix(eh3(i + vec3(0,1,0)), eh3(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(eh3(i + vec3(0,0,1)), eh3(i + vec3(1,0,1)), f.x), mix(eh3(i + vec3(0,1,1)), eh3(i + vec3(1,1,1)), f.x), f.y), f.z);
}`;
const FINISH_GLSL: Record<Finish, string> = {
  wood: `
    vec3 q = vOP;
    float g1 = evn3(vec3(q.x * 3.0, q.y * 90.0, q.z * 70.0 + q.x * 2.0));
    float g2 = evn3(vec3(q.x * 11.0, q.y * 240.0, q.z * 190.0));
    float ring = sin((q.z * 42.0 + q.y * 36.0) + g1 * 5.0) * 0.5 + 0.5;
    diffuseColor.rgb *= 0.93 + 0.10 * g1 + 0.05 * g2 - 0.05 * ring * g1;`,
  fabric: `
    float w1 = evn3(vOP * 520.0), w2 = evn3(vOP * 170.0 + 7.0);
    diffuseColor.rgb *= 0.93 + 0.09 * w1 + 0.06 * w2;`,
  leather: `
    diffuseColor.rgb *= 0.95 + 0.08 * evn3(vOP * 60.0);`,
  matte: `
    diffuseColor.rgb *= 0.975 + 0.04 * evn3(vOP * 230.0);`
};
function withFinish<M extends THREE.MeshStandardMaterial>(m: M, finish: Finish): M {
  m.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vOP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvOP = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vOP;\n${NOISE_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${FINISH_GLSL[finish]}`);
  };
  m.customProgramCacheKey = () => `finish-${finish}`;
  return m;
}
/**
 * Room objects drawn with the furniture kit ported from the "Office Designer" artifact.
 * fit: 'stretch' scales the model to the object's w/h/d; 'uniform' keeps its proportions inside that box;
 * 'desk' fits the desktop to w/d/h (the model's monitors and chair keep their size above and in front).
 */
const KIT: Partial<Record<ObjectKind, { id: string; fit: 'stretch' | 'uniform' | 'desk' }>> = {
  rack: { id: 'tech-rack-42u', fit: 'stretch' },
  server: { id: 'echo-server-4u', fit: 'stretch' },
  network: { id: 'echo-switch-2u', fit: 'stretch' },
  workstation: { id: 'ws-sitstand-140', fit: 'desk' },
  desk: { id: 'desk-fixed-140', fit: 'stretch' },
  ups: { id: 'tech-ups-tower', fit: 'uniform' },
  cabinet: { id: 'store-cabinet-supply', fit: 'stretch' }
};
const WALL_T = 0.14;     // wall thickness (m), built outside the room boundary
const STUB_H = 0.32;     // height a wall is cut down to when it stands between the camera and the room

export class RoomScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private roomGroup = new THREE.Group();
  private objectGroup = new THREE.Group();
  private deviceGroup = new THREE.Group();
  private riskGroup = new THREE.Group();
  private risk: Record<string, Risk> = {};
  private openDoors = new Set<string>();
  private doorAnim = 0;
  private walls: { full: THREE.Group; stub: THREE.Group; normal: THREE.Vector3; key: string; cuttable: boolean }[] = [];
  private plan: RoomPlan | null = null;
  /** Room outline (counter-clockwise), from the drawn plan or the width x depth rectangle. */
  private outline: Pt[] = [];
  /** Per-room textures/materials (area labels), disposed when the room is rebuilt. */
  private roomOwned: { dispose(): void }[] = [];
  private disposed = false;
  private framed = false;
  /** Door/window object id -> the wall it sits in (hidden with that wall's cutaway). */
  private openingWall = new Map<string, string>();
  private wallGroup = new THREE.Group();
  private objects: SceneObject[] = [];
  private sun: THREE.DirectionalLight;
  private fill: THREE.DirectionalLight;
  private envTex: THREE.Texture;
  private floor!: THREE.Mesh;
  private ghost: THREE.Mesh;
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private down: { x: number; y: number; t: number } | null = null;
  private frame = 0;
  private animating = false;
  private ro: ResizeObserver;
  private labelsEl: HTMLDivElement;
  private dims = { w: 10, d: 8, h: 3 };
  private devices: SceneDevice[] = [];
  private materials = new Map<string, THREE.Material>();
  mode: Mode = 'view';
  selectedId: string | null = null;

  onSelect: (sel: { type: 'device' | 'object'; id: string } | null) => void = () => {};
  onSurfaceClick: (hit: Hit) => void = () => {};
  /** Layout mode: asks where an object dragged to (x, z) may go. Returns the resolved pose and whether it is free. */
  validateMove: (id: string, x: number, z: number) => { x: number; z: number; rotation: number; ok: boolean } = (_id, x, z) => ({ x, z, rotation: 0, ok: true });
  /** Layout mode: an object was dropped at a valid pose. */
  onObjectMoved: (id: string, x: number, z: number, rotation: number) => void = () => {};
  private drag: { id: string; g: THREE.Object3D; dx: number; dz: number; last: { x: number; z: number; rotation: number } | null; moved: boolean } | null = null;
  private footprintMesh: THREE.Mesh;
  private floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

  constructor(private container: HTMLElement, private lowPower: boolean) {
    this.renderer = new THREE.WebGLRenderer({ antialias: !lowPower, powerPreference: lowPower ? 'low-power' : 'high-performance', alpha: true });
    this.renderer.setPixelRatio(lowPower ? 1 : Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = !lowPower;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;   // soft via shadow.radius
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1;
    container.appendChild(this.renderer.domElement);

    this.labelsEl = document.createElement('div');
    this.labelsEl.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden';
    container.appendChild(this.labelsEl);

    this.camera = new THREE.PerspectiveCamera(45, 1, 0.05, 400);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = !lowPower;
    this.controls.dampingFactor = 0.12;
    this.controls.maxPolarAngle = Math.PI / 2.05;
    this.controls.minDistance = 1.5;
    this.controls.screenSpacePanning = true;
    this.controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    this.controls.addEventListener('change', () => this.invalidate());

    // Soft studio light: image-based reflections (procedural room, no download), warm sun with soft shadows,
    // sky/ground fill and a cool counter-light.
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envTex = pmrem.fromScene(new RoomEnvironment(), 0.035).texture;
    pmrem.dispose();
    this.scene.environment = this.envTex;
    this.scene.environmentIntensity = 0.36;
    this.scene.add(new THREE.HemisphereLight(0xe6eef8, 0xcfc6b6, 0.62));   // the artifact's "day" light preset
    this.sun = new THREE.DirectionalLight(0xfff1dc, 2.25);
    this.sun.castShadow = !lowPower;
    const sm = lowPower ? 1024 : 2048;
    this.sun.shadow.mapSize.set(sm, sm);
    this.sun.shadow.bias = -0.00035;
    this.sun.shadow.normalBias = 0.018;
    this.sun.shadow.radius = 2.2;
    this.fill = new THREE.DirectionalLight(0xcfe0ff, 0.35);
    this.scene.add(this.sun, this.sun.target, this.fill);
    this.scene.add(this.roomGroup, this.wallGroup, this.objectGroup, this.deviceGroup, this.riskGroup);

    this.ghost = new THREE.Mesh(new THREE.SphereGeometry(0.09, 16, 12), new THREE.MeshBasicMaterial({ color: 0xf5c542, transparent: true, opacity: 0.75 }));
    this.ghost.visible = false;
    this.scene.add(this.ghost);
    // Footprint shown under an object while it is dragged: green = free, red = blocked
    this.footprintMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: 0x22c55e, transparent: true, opacity: 0.35, depthWrite: false }));
    this.footprintMesh.rotation.x = -Math.PI / 2;
    this.footprintMesh.visible = false;
    this.scene.add(this.footprintMesh);

    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', this.onDown);
    el.addEventListener('pointerup', this.onUp);
    el.addEventListener('pointercancel', this.onUp);
    el.addEventListener('pointermove', this.onMove);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    addEventListener('echo:theme', this.onTheme); this.onTheme();
    this.resize();
    // The furniture catalogue loads in the background; objects are redrawn with it once it arrives.
    if (!kitNow()) loadKit().then(() => { if (!this.disposed) this.setObjects(this.objects); }).catch(e => console.warn('catalogue failed to load', e));
  }

  // ------------------------------------------------------------ building
  private mat(key: string, make: () => THREE.Material) {
    let m = this.materials.get(key);
    if (!m) { m = make(); this.materials.set(key, m); }
    return m;
  }
  private std(color: number, extra: Extra = {}) {
    const { finish, ...params } = extra;
    return this.mat(`std-${color}-${JSON.stringify(extra)}`, () => {
      const m = new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.1, ...params });
      return finish && !this.lowPower ? withFinish(m, finish) : m;
    });
  }

  /** Puts the sun above the room so its shadow map covers exactly the room (sharper shadows). */
  private fitLights() {
    const { w, d, h } = this.dims;
    const r = Math.hypot(w, d) / 2 + 1;
    const dir = new THREE.Vector3(-0.62, 1, -0.5).normalize();
    this.sun.position.copy(dir).multiplyScalar(r * 2.2 + h + 6);
    this.sun.target.position.set(0, 0, 0);
    this.sun.target.updateMatrixWorld();
    const c = this.sun.shadow.camera;
    c.left = -r; c.right = r; c.top = r; c.bottom = -r; c.near = 0.5; c.far = r * 4.4 + h + 14;
    c.updateProjectionMatrix();
    this.fill.position.set(dir.x * -10, 6, dir.z * -10);
  }

  /**
   * Builds the room from its plan: the outline (a drawn polygon, or the width x depth rectangle) with its floor finish,
   * the named areas (own floor finish, coloured outline, name on the floor) and a base slab like an architect's model.
   */
  setRoom(w: number, d: number, h: number, plan?: RoomPlan | null, keepCamera = false) {
    this.dims = { w, d, h };
    this.plan = plan ?? null;
    this.outline = outlineOf(plan, w, d);
    for (const x of this.roomOwned) x.dispose();
    this.roomOwned = [];
    disposeGroup(this.roomGroup);
    const shapeOf = (pts: Pt[]) => new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, -z)));
    const flat = (geo: THREE.BufferGeometry, mat: THREE.Material, y: number) => {
      const m = new THREE.Mesh(geo, mat);
      m.rotation.x = -Math.PI / 2; m.position.y = y;   // shape (x, y) -> world (x, 0, -y)
      return m;
    };

    const floorKey: FloorKey = plan?.floor && FLOOR_FINISHES[plan.floor] ? plan.floor : 'raised-floor';
    this.floor = flat(new THREE.ShapeGeometry(shapeOf(this.outline)), this.floorMat(floorKey), 0);
    this.floor.receiveShadow = true;
    this.floor.userData = { surface: true };
    this.roomGroup.add(this.floor);

    for (const a of plan?.areas ?? []) {
      if (a.pts.length < 3) continue;
      const key = areaFloor(a);
      if (key !== floorKey && FLOOR_FINISHES[key]) {
        const f = flat(new THREE.ShapeGeometry(shapeOf(a.pts)), this.floorMat(key, true), 0.002);
        f.receiveShadow = true;
        this.roomGroup.add(f);
      }
      const accent = areaAccent(a.type);
      const line = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(a.pts.map(([x, z]) => new THREE.Vector3(x, 0.008, z))),
        this.mat(`area-line-${accent}`, () => new THREE.LineBasicMaterial({ color: accent, transparent: true, opacity: 0.95 })));
      this.roomGroup.add(line);
      if (a.name.trim()) {
        const lab = this.floorLabel(a.name.trim(), accent);
        const xs = a.pts.map(p => p[0]), size = Math.max(0.5, Math.min(Math.max(...xs) - Math.min(...xs), Math.sqrt(polygonArea(a.pts)) * 1.4));
        const lh = Math.min(0.34, (size * 0.85) / lab.aspect);
        const plane = flat(new THREE.PlaneGeometry(lh * lab.aspect, lh), lab.mat, 0.012);
        const [cx, cz] = centroid(a.pts);
        plane.position.x = cx; plane.position.z = cz;
        plane.renderOrder = 2;
        this.roomGroup.add(plane);
      }
    }

    // Base slab under room and walls, following the outline.
    const slabGeo = new THREE.ExtrudeGeometry(shapeOf(offsetPolygon(this.outline, WALL_T + 0.15)), { depth: 0.16, bevelEnabled: false });
    const slab = new THREE.Mesh(slabGeo, this.std(0x0d0e11, { roughness: 0.55, metalness: 0.3 }));
    slab.rotation.x = -Math.PI / 2; slab.position.y = -0.161;
    slab.receiveShadow = true;
    this.roomGroup.add(slab);
    const rim = new THREE.LineSegments(new THREE.EdgesGeometry(slabGeo, 30), this.mat('edge', () => new THREE.LineBasicMaterial({ color: 0xc9a43e, transparent: true, opacity: 0.55 })));
    rim.rotation.copy(slab.rotation); rim.position.copy(slab.position);
    this.roomGroup.add(rim);

    this.fitLights();
    this.buildWalls();
    if (!keepCamera || !this.framed) { this.frameCamera(); this.framed = true; }
    this.invalidate();
  }

  /** Floor finishes drawn into small tiling textures (no downloads), one texture per finish, scaled in metres. */
  private floorMat(key: FloorKey, overlay = false) {
    return this.mat(`floor-${key}-${overlay}`, () => {
      const f = FLOOR_FINISHES[key];
      const size = FLOOR_TILE_M[f.kind];
      const tex = this.tex(`floor-${key}`, (c, s) => drawFloor(c, s, f.kind, f.color), 256, [1, 1]);
      tex.repeat.set(1 / size, 1 / size);
      tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
      return new THREE.MeshStandardMaterial({
        map: tex, roughness: FLOOR_ROUGH[f.kind], metalness: f.kind === 'raised' ? 0.2 : 0, envMapIntensity: f.kind === 'raised' ? 0.8 : 0.5,
        polygonOffset: overlay, polygonOffsetFactor: overlay ? -2 : 0, polygonOffsetUnits: overlay ? -2 : 0
      });
    });
  }

  /** An area's name, drawn flat on the floor. */
  private floorLabel(text: string, color: string) {
    const cv = document.createElement('canvas'), H = 72, font = '600 40px Inter, system-ui, sans-serif';
    let c = cv.getContext('2d')!;
    c.font = font;
    const W = Math.ceil(c.measureText(text).width) + 40;
    cv.width = W; cv.height = H;
    c = cv.getContext('2d')!;
    c.fillStyle = 'rgba(255,255,255,0.84)';
    c.beginPath(); c.roundRect(1, 1, W - 2, H - 2, (H - 2) / 2); c.fill();
    c.strokeStyle = color; c.lineWidth = 3; c.stroke();
    c.font = font; c.fillStyle = '#1b1d22'; c.textBaseline = 'middle'; c.fillText(text, 20, H / 2 + 2);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false });
    this.roomOwned.push(tex, mat);
    return { mat, aspect: W / H };
  }

  private wallMat() { return this.std(0x55575e, { roughness: 0.85, metalness: 0.04, finish: 'matte' }); }

  /**
   * Walls along every edge of the outline (WALL_T thick, outside the room, so they never take floor space) and along
   * the edges of walled areas (10 cm partitions centred on the edge: solid, glass or half height).
   * Doors and windows snap to a wall (layout.ts), so each one cuts a matching opening in it.
   * Solid walls are built twice: full height, and cut down to STUB_H for when they stand between the camera and the room.
   */
  private buildWalls() {
    disposeGroup(this.wallGroup);
    this.walls = [];
    this.openingWall.clear();
    const { h } = this.dims;
    const walls = wallsOf(this.outline, this.plan?.areas ?? []);
    const wallMat = this.wallMat();
    const capMat = this.trim;
    const glassMat = this.mat('wall-glass', () => new THREE.MeshPhysicalMaterial({ color: 0xd6ecf7, transparent: true, opacity: 0.2, roughness: 0.05, metalness: 0, envMapIntensity: 1.4, depthWrite: false, side: THREE.DoubleSide }));
    const frameMat = this.std(0x2a2d33, { roughness: 0.35, metalness: 0.6 });

    // convex corners of the outline: outer walls are extended there to close the corner
    const n = this.outline.length, convex = new Set<Pt>();
    for (let i = 0; i < n; i++) {
      const p = this.outline[(i - 1 + n) % n], c = this.outline[i], q = this.outline[(i + 1) % n];
      if ((c[0] - p[0]) * (q[1] - c[1]) - (c[1] - p[1]) * (q[0] - c[0]) > 0) convex.add(c);
    }

    type Opening = { u0: number; u1: number; y0: number; y1: number };
    const openings: Opening[][] = walls.map(() => []);
    for (const o of this.objects) {
      if (o.kind !== 'door' && o.kind !== 'window') continue;
      const def = OBJECT_DEFAULTS[o.kind];
      const ow = Number(o.w ?? def.w), oh = Number(o.h ?? def.h), y = Number(o.y) || 0;
      let best = -1, bestD = 0.4, bestT = 0;
      walls.forEach((wl, i) => { const r = segDist([Number(o.x), Number(o.z)], wl.a, wl.b); if (r.d <= bestD) { bestD = r.d; best = i; bestT = r.t; } });
      if (best < 0) continue;                                // not against a wall
      const u = bestT * walls[best].len, pad = o.kind === 'door' ? 0.06 : 0.02;
      const top = o.kind === 'door' ? oh + 0.08 : y + oh;
      this.openingWall.set(o.id, String(best));
      openings[best].push({ u0: u - ow / 2 - pad, u1: u + ow / 2 + pad, y0: o.kind === 'door' ? 0 : y, y1: Math.min(top, h - 0.05) });
    }

    walls.forEach((wl, i) => {
      const T = wl.outer ? WALL_T : 0.1;
      const top = wl.style === 'half' ? Math.min(1.1, h) : h;
      const e0 = wl.outer ? (convex.has(wl.a) ? T : 0) : T / 2, e1 = wl.outer ? (convex.has(wl.b) ? T : 0) : T / 2;
      const off = wl.outer ? -T / 2 : 0;                     // outline walls stand outside the room
      const full = new THREE.Group(), stub = new THREE.Group();
      for (const grp of [full, stub]) {
        grp.position.set(wl.a[0] + wl.nx * off, 0, wl.a[1] + wl.nz * off);
        grp.rotation.y = Math.atan2(-wl.uz, wl.ux);          // local x runs along the wall from a to b
      }
      const piece = (grp: THREE.Group, u0: number, u1: number, y0: number, y1: number, mat: THREE.Material, t = T) => {
        if (u1 - u0 < 0.005 || y1 - y0 < 0.005) return;
        const m = new THREE.Mesh(new THREE.BoxGeometry(u1 - u0, y1 - y0, t), mat);
        m.position.set((u0 + u1) / 2, (y0 + y1) / 2, 0);
        const shadow = !this.lowPower && mat !== glassMat;
        m.castShadow = shadow; m.receiveShadow = shadow;
        grp.add(m);
      };
      const ops = openings[i].map(o => ({ ...o, u0: Math.max(o.u0, -e0), u1: Math.min(o.u1, wl.len + e1) })).sort((a, b) => a.u0 - b.u0);
      if (wl.style === 'glass') {
        // glazed partition: framed panes, posts at most 1.2 m apart, solid head above doors
        const runs: [number, number][] = [];
        let u = -e0;
        for (const o of ops) {
          runs.push([u, o.u0]);
          if (o.y0 > 0.01) piece(full, o.u0, o.u1, 0, o.y0, glassMat, 0.012);
          if (o.y1 < top) { piece(full, o.u0, o.u1, o.y1, top, glassMat, 0.012); piece(full, o.u0, o.u1, o.y1 - 0.04, o.y1, frameMat, 0.06); }
          u = Math.max(u, o.u1);
        }
        runs.push([u, wl.len + e1]);
        for (const [r0, r1] of runs) {
          if (r1 - r0 < 0.02) continue;
          piece(full, r0, r1, 0.06, top - 0.05, glassMat, 0.012);
          piece(full, r0, r1, 0, 0.06, frameMat, 0.07);
          const k = Math.max(1, Math.ceil((r1 - r0) / 1.2));
          for (let j = 0; j <= k; j++) { const pu = r0 + ((r1 - r0) * j) / k; piece(full, Math.max(r0, pu - 0.025), Math.min(r1, pu + 0.025), 0, top, frameMat, 0.07); }
        }
        piece(full, -e0, wl.len + e1, top - 0.05, top, frameMat, 0.07);
      } else {
        for (const [grp, gtop] of wl.style === 'solid' ? [[full, top], [stub, STUB_H]] as const : [[full, top]] as const) {
          let u = -e0;
          for (const o of ops) {
            piece(grp, u, o.u0, 0, gtop, wallMat);                                 // solid run before the opening
            piece(grp, o.u0, o.u1, 0, Math.min(o.y0, gtop), wallMat);              // below a window
            if (o.y1 < gtop) piece(grp, o.u0, o.u1, o.y1, gtop, wallMat);          // lintel above
            u = Math.max(u, o.u1);
          }
          piece(grp, u, wl.len + e1, 0, gtop, wallMat);
          piece(grp, -e0, wl.len + e1, gtop, gtop + 0.012, capMat, T + 0.004);     // thin gold cap along the top
        }
      }
      stub.visible = false;
      this.wallGroup.add(full, stub);
      this.walls.push({ full, stub, normal: new THREE.Vector3(wl.nx, 0, wl.nz), key: String(i), cuttable: wl.style === 'solid' });
    });
  }

  /** A catalogue model (shared geometry, the artifact's materials), scaled into the object's box. */
  private kitModel(item: KitItem, pick: THREE.Object3D, sx: number, sy: number, sz: number) {
    const k = kitNow()!, def = item.def, model = new THREE.Group(), detail = !this.lowPower;
    model.scale.set(sx, sy, sz);
    const mats = k.kitMaterials();
    const accent = new THREE.Color(k.PALETTE[def.accent ?? ''] ?? def.accent ?? '#8a8f96');
    for (const part of item.parts) {
      const mat = mats[part.cls];
      let mesh: THREE.Mesh;
      if (part.accent) { const im = new THREE.InstancedMesh(part.geometry, mat, 1); im.setMatrixAt(0, new THREE.Matrix4()); im.setColorAt(0, accent); mesh = im; }
      else mesh = new THREE.Mesh(part.geometry, mat);
      mesh.castShadow = detail && part.cls !== 'glass' && part.cls !== 'glow';
      mesh.receiveShadow = detail && part.cls !== 'glow';
      if (part.cls === 'glass') mesh.renderOrder = 5;
      mesh.userData = { pick, shared: true };
      model.add(mesh);
    }
    return model;
  }

  /** Straight-down view of the room: a live floor plan (same devices, same status colours). */
  topView() {
    const { w, d } = this.dims;
    const r = Math.max(w, d);
    this.controls.target.set(0, 0, 0);
    this.camera.position.set(0, r * 1.55, 0.001);
    this.controls.update();
    this.invalidate();
  }

  frameCamera() {
    const { w, d } = this.dims;
    const r = Math.max(w, d);
    this.camera.position.set(r * 0.55, r * 0.75, r * 0.95);
    this.controls.target.set(0, 0.6, 0);
    this.controls.maxDistance = r * 3;
    this.controls.update();
    this.invalidate();
  }

  setObjects(objects: SceneObject[]) {
    this.objects = objects;
    this.buildWalls();
    disposeGroup(this.objectGroup);
    for (const o of objects) this.objectGroup.add(this.buildObject(o));
    this.applySelection();
    this.applyDoors(true);
    this.applyRisk();
    this.invalidate();
  }

  private textures = new Map<string, THREE.Texture>();
  /** Small procedural textures (perforated rack door, screens), generated once per scene. */
  private tex(key: string, draw: (c: CanvasRenderingContext2D, s: number) => void, size = 128, repeat?: [number, number]) {
    let t = this.textures.get(key);
    if (!t) {
      const cv = document.createElement('canvas'); cv.width = cv.height = size;
      draw(cv.getContext('2d')!, size);
      t = new THREE.CanvasTexture(cv);
      t.colorSpace = THREE.SRGBColorSpace;
      if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(...repeat); }
      this.textures.set(key, t);
    }
    return t;
  }
  private perforated(w: number, h: number) {
    const t = this.tex('perf', (c, s) => {
      c.fillStyle = '#20252c'; c.fillRect(0, 0, s, s);
      c.fillStyle = '#0a0c0f';
      for (let y = 4; y < s; y += 8) for (let x = (y / 8) % 2 ? 8 : 4; x < s; x += 8) { c.beginPath(); c.arc(x, y, 2.2, 0, Math.PI * 2); c.fill(); }
    }, 128, [1, 1]).clone();
    t.needsUpdate = true; t.repeat.set(w / 0.25, h / 0.25);
    return t;
  }

  private buildObject(o: SceneObject): THREE.Object3D {
    const def = OBJECT_DEFAULTS[o.kind];
    const w = Number(o.w ?? def.w), d = Number(o.d ?? def.d), h = Number(o.h ?? def.h);
    const g = new THREE.Group();
    g.position.set(Number(o.x), Number(o.y), Number(o.z));
    g.rotation.y = Number(o.rotation);
    g.userData = { type: 'object', id: o.id, kind: o.kind, height: h, label: o.label || def.label };
    const detail = !this.lowPower;
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, parent: THREE.Object3D = g) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z); m.castShadow = detail; m.receiveShadow = detail;
      m.userData.pick = g;
      parent.add(m);
      return m;
    };
    const box = (bw: number, bh: number, bd: number, color: number | THREE.Material, y = bh / 2, extra: Extra = {}, x = 0, z = 0, parent: THREE.Object3D = g) =>
      add(new THREE.BoxGeometry(bw, bh, bd), typeof color === 'number' ? this.std(color, extra) : color, x, y, z, parent);
    // Softened edges catch the light the way real furniture does (plain boxes on low-power devices).
    const rbox = (bw: number, bh: number, bd: number, color: number | THREE.Material, y = bh / 2, extra: Extra = {}, x = 0, z = 0, parent: THREE.Object3D = g, r = 0.02) =>
      add(detail ? new RoundedBoxGeometry(bw, bh, bd, 2, Math.min(r, bw / 2.2, bh / 2.2, bd / 2.2)) : new THREE.BoxGeometry(bw, bh, bd),
        typeof color === 'number' ? this.std(color, extra) : color, x, y, z, parent);
    const cyl = (rt: number, rb: number, ch: number, color: number, y: number, extra: Extra = {}, x = 0, z = 0, parent: THREE.Object3D = g, seg = 16) =>
      add(new THREE.CylinderGeometry(rt, rb, ch, seg), this.std(color, extra), x, y, z, parent);
    const led = (x: number, y: number, z: number, color = 0x4ade80, parent: THREE.Object3D = g) => detail && box(0.012, 0.012, 0.006, color, y, { emissive: color, emissiveIntensity: 1.6 }, x, z, parent);
    const metal = { metalness: 0.55, roughness: 0.45 };
    const chrome = { metalness: 0.92, roughness: 0.3 };

    if (o.kind === 'item') {
      const item = o.item ? kitItem(o.item) : null;
      if (!item) { rbox(w, h, d, 0xd8d4cc, h / 2, { transparent: true, opacity: 0.5, roughness: 0.9 }); return g; }  // catalogue still loading
      g.add(this.kitModel(item, g, w / item.def.w, h / item.def.h, d / item.def.d));
      if (!o.label) g.userData.label = item.def.name;
      return g;
    }
    const kit = KIT[o.kind], item = kit && kitItem(kit.id);
    if (kit && item) {
      const def = item.def;
      const model = kit.fit === 'stretch' ? this.kitModel(item, g, w / def.w, h / def.h, d / def.d)
        : kit.fit === 'uniform' ? this.kitModel(item, g, ...Array(3).fill(Math.min(w / def.w, h / def.h, d / def.d)) as [number, number, number])
        // desk: the artifact's workstation desk is 1.4 x 0.7 m, top at 0.74 m, set 0.3 m behind the item's centre
        : this.kitModel(item, g, w / 1.4, h / 0.74, d / 0.7);
      if (kit.fit === 'desk') model.position.z = 0.3 * (d / 0.7);
      g.add(model);
      return g;
    }

    switch (o.kind) {
      case 'rack': {
        const frameC = 0x16191e;
        rbox(w, 0.04, d, frameC, h - 0.02, { metalness: 0.7, roughness: 0.32 }, 0, 0, g, 0.01);         // top
        box(w - 0.02, 0.006, 0.012, 0xc9a43e, h - 0.035, chrome, 0, d / 2 - 0.002);                   // gold brand strip
        box(w, 0.06, d, frameC, 0.05, metal);                           // plinth
        for (const sx of [-1, 1]) box(0.02, h - 0.1, d, 0x22272e, h / 2, metal, sx * (w / 2 - 0.01));   // side panels
        box(w - 0.04, h - 0.1, 0.02, 0x15181c, h / 2, metal, 0, -d / 2 + 0.01);                       // back
        // equipment inside, visible through the perforated door
        const u = 0.0445, usable = h - 0.2;
        let y = 0.12;
        while (y < usable) {
          const size = [1, 2, 2, 1, 4][Math.floor((y * 37) % 5)];
          const uh = Math.min(size * u, usable - y);
          box(w * 0.86, uh - 0.004, d * 0.8, 0x2b313a, y + uh / 2, metal);
          box(w * 0.86, uh - 0.006, 0.006, 0x1a1e24, y + uh / 2, {}, 0, d * 0.4 + 0.003);
          led(w * 0.36, y + uh / 2, d * 0.4 + 0.008, (y * 100) % 7 < 1 ? 0x60a5fa : 0x4ade80);
          y += uh + 0.002;
        }
        // perforated front door with a handle
        const doorMat = this.mat(`perf-${w}-${h}`, () => new THREE.MeshStandardMaterial({ map: this.perforated(w - 0.04, h - 0.12), transparent: true, opacity: 0.88, metalness: 0.4, roughness: 0.5 }));
        box(w - 0.04, h - 0.12, 0.015, doorMat, h / 2, {}, 0, d / 2 - 0.005);
        box(0.02, 0.22, 0.03, 0xaeb6c2, h * 0.55, metal, w / 2 - 0.07, d / 2 + 0.01);
        if (detail) for (const sx of [-1, 1]) for (const sz of [-1, 1]) add(new THREE.CylinderGeometry(0.025, 0.025, 0.04, 12), this.std(0x101215), sx * (w / 2 - 0.06), 0.02, sz * (d / 2 - 0.08));
        break;
      }
      case 'server': {
        rbox(w, h, d, 0x2a3038, h / 2, metal, 0, 0, g, 0.008);
        box(w, h * 0.9, 0.012, 0x14171b, h / 2, {}, 0, d / 2 + 0.006);
        const bays = Math.max(2, Math.floor(w / 0.06));
        for (let i = 0; i < bays; i++) box(0.045, h * 0.55, 0.006, 0x3a414c, h / 2, metal, -w / 2 + 0.04 + i * ((w - 0.12) / bays), d / 2 + 0.014);
        led(w / 2 - 0.03, h * 0.7, d / 2 + 0.014); led(w / 2 - 0.05, h * 0.7, d / 2 + 0.014, 0x60a5fa);
        break;
      }
      case 'network': {
        rbox(w, h, d, 0x1d2733, h / 2, metal, 0, 0, g, 0.006);
        box(w, h * 0.86, 0.008, 0x10151b, h / 2, {}, 0, d / 2 + 0.004);
        for (let r = 0; r < 2; r++) for (let i = 0; i < 12; i++) {
          const x = -w / 2 + 0.05 + i * ((w - 0.12) / 12);
          box(0.026, 0.02, 0.006, 0x050608, h / 2 + (r ? -0.013 : 0.013), {}, x, d / 2 + 0.01);
          if (i % 3 !== 2) led(x, h / 2 + (r ? -0.028 : 0.028), d / 2 + 0.01, r ? 0xfbbf24 : 0x4ade80);
        }
        break;
      }
      case 'workstation': case 'desk': {
        // Walnut top on a slim black steel frame
        rbox(w, 0.035, d, 0x7a5638, h - 0.0175, { roughness: 0.55, finish: 'wood' }, 0, 0, g, 0.012);
        for (const sx of [-1, 1]) {
          const lx = sx * (w / 2 - 0.07);
          box(0.05, h - 0.035, 0.05, 0x1a1c20, (h - 0.035) / 2, metal, lx, -d / 2 + 0.08);
          box(0.05, h - 0.035, 0.05, 0x1a1c20, (h - 0.035) / 2, metal, lx, d / 2 - 0.08);
          box(0.05, 0.03, d - 0.1, 0x1a1c20, 0.015, metal, lx, 0);                                    // foot
          box(0.05, 0.04, d - 0.16, 0x1a1c20, h - 0.055, metal, lx, 0);                               // top rail
        }
        box(w - 0.19, 0.04, 0.03, 0x1a1c20, h - 0.055, metal, 0, -d / 2 + 0.08);                      // cross rail
        if (o.kind === 'workstation') {
          const screen = this.mat('screen', () => new THREE.MeshStandardMaterial({ map: this.tex('screen', (c, s) => {
            const gr = c.createLinearGradient(0, 0, s, s); gr.addColorStop(0, '#1b2238'); gr.addColorStop(1, '#0b0e16'); c.fillStyle = gr; c.fillRect(0, 0, s, s);
            c.fillStyle = '#f5c542'; c.fillRect(s * 0.1, s * 0.62, s * 0.8, 2);
            c.fillStyle = '#5eead4'; for (let i = 0; i < 6; i++) c.fillRect(s * 0.1 + i * s * 0.13, s * 0.57 - i * 6, s * 0.08, 6 + i * 6);
            c.fillStyle = 'rgba(255,255,255,0.5)'; c.fillRect(s * 0.1, s * 0.12, s * 0.35, 4); c.fillRect(s * 0.1, s * 0.2, s * 0.22, 3);
          }), emissive: 0xffffff, emissiveMap: this.textures.get('screen') ?? null, emissiveIntensity: 0.55, roughness: 0.25 }));
          const mz = -d / 4;
          rbox(0.62, 0.37, 0.022, 0x0d0f12, h + 0.35, { roughness: 0.4, metalness: 0.3 }, 0, mz, g, 0.008);  // monitor shell
          box(0.6, 0.345, 0.003, screen, h + 0.355, {}, 0, mz + 0.012);
          box(0.05, 0.2, 0.025, 0x9aa1ab, h + 0.11, chrome, 0, mz - 0.03);                                // arm
          rbox(0.24, 0.012, 0.18, 0x9aa1ab, h + 0.006, chrome, 0, mz - 0.03, g, 0.005);                   // foot
          rbox(0.44, 0.016, 0.14, 0x22252b, h + 0.008, { roughness: 0.6 }, -0.04, d / 8, g, 0.006);      // keyboard
          rbox(0.06, 0.02, 0.1, 0x22252b, h + 0.01, { roughness: 0.6 }, 0.28, d / 8, g, 0.01);          // mouse
          rbox(0.2, 0.42, 0.44, 0x1b1e23, 0.23, metal, w / 2 - 0.22, -0.02, g, 0.015);                    // tower
          led(w / 2 - 0.22, 0.4, 0.2, 0xf5c542);
          // Task chair: five-star base, gas lift, fabric seat and back
          const chair = new THREE.Group(); chair.position.set(0.05, 0, d / 2 + 0.32); chair.rotation.y = 0.18; g.add(chair);
          if (detail) {
            for (let i = 0; i < 5; i++) {
              const a = (i / 5) * Math.PI * 2;
              const spoke = add(new THREE.BoxGeometry(0.29, 0.025, 0.035), this.std(0x15171a, metal), Math.cos(a) * 0.14, 0.07, Math.sin(a) * 0.14, chair);
              spoke.rotation.y = -a;
              add(new THREE.SphereGeometry(0.025, 10, 8), this.std(0x0c0d0f, { roughness: 0.6 }), Math.cos(a) * 0.27, 0.025, Math.sin(a) * 0.27, chair);
            }
            cyl(0.022, 0.022, 0.32, 0x9aa1ab, 0.24, chrome, 0, 0, chair, 12);
          } else box(0.5, 0.03, 0.5, 0x15181c, 0.04, {}, 0, 0, chair);
          rbox(0.5, 0.075, 0.48, 0x2f3542, 0.46, { roughness: 0.95, finish: 'fabric' }, 0, 0, chair, 0.035);
          rbox(0.46, 0.52, 0.06, 0x2f3542, 0.8, { roughness: 0.95, finish: 'fabric' }, 0, 0.23, chair, 0.03);
          box(0.05, 0.22, 0.03, 0x15171a, 0.56, metal, 0, 0.25, chair);                                   // back spine
          for (const sx of [-1, 1]) {
            box(0.03, 0.18, 0.03, 0x15171a, 0.56, metal, sx * 0.23, 0.02, chair);                         // armrest post
            rbox(0.06, 0.025, 0.24, 0x15171a, 0.66, { roughness: 0.5, finish: 'leather' }, sx * 0.23, 0.02, chair, 0.012);
          }
        }
        break;
      }
      case 'door': {
        // Frame (two jambs + header) stays; the leaf hangs on a hinge at its left edge so it can swing open (setDoors).
        const frameC = this.std(0x5b6573, metal);
        for (const sx of [-1, 1]) { const j = box(0.06, h + 0.05, d + 0.04, frameC, (h + 0.05) / 2, {}, sx * (w / 2 + 0.03)); j.userData.frame = true; }
        const head = box(w + 0.12, 0.06, d + 0.04, frameC, h + 0.05); head.userData.frame = true;
        const hinge = new THREE.Group();
        hinge.position.x = -w / 2;
        hinge.userData.hinge = true;
        g.add(hinge);
        const leafMat = this.std(0x3b3f47, { roughness: 0.45, metalness: 0.25, finish: 'matte' });
        box(w, h, d, leafMat, h / 2, {}, w / 2, 0, hinge);
        for (const zf of [1, -1]) {
          box(w * 0.18, h * 0.55, 0.006, 0x8fd3ff, h * 0.6, { transparent: true, opacity: 0.35, roughness: 0.05 }, w * 0.3, zf * (d / 2 + 0.003), hinge);   // vision strip
          box(0.012, h - 0.02, 0.004, 0xc9a43e, h / 2, chrome, w - 0.008, zf * (d / 2 + 0.002), hinge);                   // gold edge trim
          box(0.14, 0.022, 0.03, 0xd9dde3, 1.02, chrome, w - 0.15, zf * (d / 2 + 0.02), hinge);                           // lever
          box(0.03, 0.08, 0.012, 0xd9dde3, 1.02, chrome, w - 0.09, zf * (d / 2 + 0.008), hinge);                          // rose
        }
        box(0.08, 0.12, 0.005, 0x2a2f36, 1.25, {}, w - 0.12, d / 2 + 0.005, hinge);                                       // badge reader
        led(w - 0.12, 1.29, d / 2 + 0.01, 0x22c55e, hinge);
        break;
      }
      case 'window': {
        const frameC = this.std(0x1c1e22, { metalness: 0.6, roughness: 0.35 });
        const glass = this.mat('glass', () => new THREE.MeshPhysicalMaterial({ color: 0xbfe4ff, transparent: true, opacity: 0.22, roughness: 0.04, metalness: 0, envMapIntensity: 1.6, depthWrite: false, side: THREE.DoubleSide }));
        box(w, h, d * 0.4, glass, h / 2);
        for (const yy of [0.02, h - 0.02]) box(w, 0.04, d, frameC, yy);
        for (const xx of [-w / 2 + 0.02, 0, w / 2 - 0.02]) box(0.04, h, d, frameC, h / 2, {}, xx);
        rbox(w + 0.1, 0.03, d + 0.16, 0x7a5638, -0.015, { roughness: 0.5, finish: 'wood' }, 0, 0.06, g, 0.008);      // sill
        break;
      }
      case 'cooling': {
        rbox(w, h, d, 0xd9dce1, h / 2, { roughness: 0.42, metalness: 0.15, finish: 'matte' }, 0, 0, g, 0.025);
        box(w * 0.9, 0.012, d * 0.9, 0x9aa3ae, h + 0.006);
        const grille = this.mat('grille', () => new THREE.MeshStandardMaterial({ map: this.tex('grille', (c, s) => { c.fillStyle = '#3b434d'; c.fillRect(0, 0, s, s); c.fillStyle = '#1f252c'; for (let y = 0; y < s; y += 8) c.fillRect(0, y, s, 4); }), roughness: 0.8 }));
        for (const yy of [h * 0.3, h * 0.62]) {
          box(w * 0.8, h * 0.26, 0.01, grille, yy, {}, 0, d / 2 + 0.005);
          if (detail) { const fan = add(new THREE.TorusGeometry(Math.min(w, h * 0.26) * 0.34, 0.012, 8, 32), this.std(0x9aa3ae, metal), 0, yy, d / 2 + 0.014); fan.userData.pick = g; }
        }
        box(w * 0.4, 0.1, 0.01, 0x0f172a, h * 0.88, { emissive: 0x0ea5e9, emissiveIntensity: 0.35 }, 0, d / 2 + 0.006);
        break;
      }
      case 'ups': {
        rbox(w, h, d, 0x24282f, h / 2, metal, 0, 0, g, 0.025);
        box(w * 0.94, h * 0.94, 0.01, 0x1a1d22, h / 2, {}, 0, d / 2 + 0.005);
        box(w * 0.45, 0.1, 0.008, 0x0b1220, h * 0.82, { emissive: 0x22c55e, emissiveIntensity: 0.4 }, 0, d / 2 + 0.011);
        for (let i = 0; i < 8; i++) box(w * 0.7, 0.012, 0.008, 0x101215, h * 0.15 + i * 0.05, {}, 0, d / 2 + 0.011);
        led(w * 0.3, h * 0.82, d / 2 + 0.014); led(w * 0.3 - 0.03, h * 0.82, d / 2 + 0.014, 0xfbbf24);
        break;
      }
      case 'cabinet': {
        rbox(w, h, d, 0x3a3e46, h / 2, { roughness: 0.5, metalness: 0.3, finish: 'matte' }, 0, 0, g, 0.015);
        const n = Math.max(2, Math.round(h / 0.35));
        for (let i = 0; i < n; i++) {
          const yy = (h / n) * (i + 0.5);
          rbox(w * 0.94, h / n - 0.02, 0.012, 0x464b54, yy, { roughness: 0.45, metalness: 0.3 }, 0, d / 2 + 0.006, g, 0.004);
          box(w * 0.3, 0.016, 0.02, 0xc9a43e, yy + (h / n) * 0.25, chrome, 0, d / 2 + 0.02);
        }
        break;
      }
      case 'pillar': {
        // A structural column in the wall finish, floor to ceiling (cut down like the walls when it is in front of the room).
        const ph = this.dims.h, wallMat = this.wallMat();
        const full = new THREE.Group(), stub = new THREE.Group();
        for (const [grp, top] of [[full, ph], [stub, STUB_H]] as const) {
          rbox(w, top, d, wallMat, top / 2, {}, 0, 0, grp, 0.012);
          box(w + 0.03, 0.1, d + 0.03, 0x1a1c20, 0.05, { roughness: 0.6, metalness: 0.2 }, 0, 0, grp);                 // skirting
          box(w + 0.006, 0.012, d + 0.006, 0xc9a43e, top + 0.006, { roughness: 0.35, metalness: 0.8 }, 0, 0, grp);       // gold cap
        }
        stub.visible = false;
        g.add(full, stub);
        g.userData.structure = { full, stub };
        g.userData.height = ph;
        break;
      }
    }
    return g;
  }

  setDevices(devices: SceneDevice[]) {
    this.devices = devices;
    disposeGroup(this.deviceGroup);
    for (const dv of devices) {
      if (!dv.placed) continue;
      const g = new THREE.Group();
      g.position.set(dv.x, dv.y, dv.z);
      g.rotation.y = dv.rotation;
      g.userData = { type: 'device', id: dv.id, status: dv.status };
      const color = STATUS_COLOR[dv.status];
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.1, 0.12), this.std(0xe6e9ee, { roughness: 0.4 }));
      body.castShadow = !this.lowPower;
      body.userData.pick = g;
      const lens = new THREE.Mesh(new THREE.SphereGeometry(0.045, 20, 14), this.mat(`led-${dv.status}`, () => new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 1.6 })));
      lens.position.set(0, 0.075, 0);
      lens.userData.pick = g;
      const halo = new THREE.Mesh(new THREE.RingGeometry(0.16, 0.2, 32), this.mat(`halo-${dv.status}`, () => new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false })));
      halo.rotation.x = -Math.PI / 2;
      halo.position.y = -dv.y + 0.01;
      halo.userData = { halo: true, critical: dv.status === 'critical' };
      g.add(body, lens, halo);
      if (dv.y > 0.15) {
        const stem = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, -0.05, 0), new THREE.Vector3(0, -dv.y + 0.01, 0)]),
          this.mat(`stem-${dv.status}`, () => new THREE.LineDashedMaterial({ color, dashSize: 0.06, gapSize: 0.04, transparent: true, opacity: 0.6 })));
        stem.computeLineDistances();
        g.add(stem);
      }
      this.deviceGroup.add(g);
    }
    this.applySelection();
    this.updateAnimation();
    this.invalidate();
  }

  /** Doors whose sensor reports "open" swing open (animated); the others close. */
  setDoors(openIds: Iterable<string>) {
    const next = new Set(openIds);
    if (next.size === this.openDoors.size && [...next].every(id => this.openDoors.has(id))) return;
    this.openDoors = next;
    this.applyDoors(this.lowPower);
  }

  private applyDoors(instant: boolean) {
    const target = (g: THREE.Object3D) => (this.openDoors.has(g.userData.id) ? -Math.PI * 0.45 : 0);
    const hinges = this.objectGroup.children.filter(g => g.userData.kind === 'door')
      .map(g => ({ g, h: g.children.find(c => c.userData.hinge) })).filter(x => x.h) as { g: THREE.Object3D; h: THREE.Object3D }[];
    if (instant) { for (const { g, h } of hinges) h.rotation.y = target(g); this.invalidate(); return; }
    const from = hinges.map(x => x.h.rotation.y), start = performance.now(), id = ++this.doorAnim;
    const step = () => {
      if (id !== this.doorAnim) return;
      const k = Math.min(1, (performance.now() - start) / 700), e = 1 - Math.pow(1 - k, 3);
      hinges.forEach(({ g, h }, i) => { h.rotation.y = from[i] + (target(g) - from[i]) * e; });
      this.render();
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  /** Highlights equipment at risk: a tinted glowing box around each object, red for critical (pulsing), amber for warning. */
  setRisk(risk: Record<string, Risk>) {
    this.risk = risk;
    this.applyRisk();
  }

  private applyRisk() {
    // Highlight materials are per highlight (not cached), so dispose them with their meshes.
    this.riskGroup.traverse(o => { const m = (o as THREE.Mesh).material as THREE.Material | undefined; m?.dispose(); });
    disposeGroup(this.riskGroup);
    let lights = 0;
    for (const g of this.objectGroup.children) {
      const level = this.risk[g.userData.id];
      if (!level) continue;
      const box = new THREE.Box3().setFromObject(g);
      const size = box.getSize(new THREE.Vector3()).addScalar(0.12), center = box.getCenter(new THREE.Vector3());
      const color = level === 'critical' ? 0xef4444 : 0xf59e0b;
      const geo = new THREE.BoxGeometry(size.x, size.y, size.z);
      const fill = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: level === 'critical' ? 0.22 : 0.16, depthWrite: false }));
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.95 }));
      fill.position.copy(center); edges.position.copy(center);
      fill.userData = { riskPulse: level === 'critical', objectId: g.userData.id };
      this.riskGroup.add(fill, edges);
      if (lights++ >= 6) continue;                       // each light costs every material: a few are enough
      const glow = new THREE.PointLight(color, level === 'critical' ? 2.2 : 1.2, 3);
      glow.position.set(center.x, box.max.y + 0.2, center.z);
      this.riskGroup.add(glow);
    }
    this.updateAnimation();
    this.invalidate();
  }

  private updateAnimation() {
    const pulse = !this.lowPower && (this.devices.some(d => d.placed && d.status === 'critical') || Object.values(this.risk).includes('critical'));
    if (pulse && !this.animating) { this.animating = true; this.loop(); }
    if (!pulse) this.animating = false;
  }

  select(id: string | null) { this.selectedId = id; this.applySelection(); this.invalidate(); }

  private applySelection() {
    for (const g of [...this.deviceGroup.children, ...this.objectGroup.children]) {
      const sel = g.userData.id === this.selectedId;
      g.traverse(o => {
        if ((o as THREE.Mesh).isMesh && !o.userData.halo) {
          const m = o as THREE.Mesh;
          if (sel && !o.userData.outline) {
            if (m.userData.outlineRef) return;           // already highlighted: a second one would never be removed
            const outline = new THREE.Mesh(m.geometry, this.mat('outline', () => new THREE.MeshBasicMaterial({ color: 0x5eead4, side: THREE.BackSide })));
            outline.scale.setScalar(1.06);
            if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
            outline.position.copy(m.geometry.boundingBox!.getCenter(new THREE.Vector3())).multiplyScalar(-0.06);
            outline.userData.outline = true;
            m.userData.outlineRef = outline;
            m.add(outline);
          } else if (!sel && m.userData.outlineRef) {
            m.remove(m.userData.outlineRef);
            m.userData.outlineRef = undefined;
          }
        }
      });
    }
  }

  setMode(mode: Mode) {
    this.mode = mode;
    this.ghost.visible = false;
    this.renderer.domElement.style.cursor = mode === 'view' ? 'grab' : mode === 'layout' ? 'default' : 'crosshair';
    this.invalidate();
  }

  focus(x: number, z: number) {
    const off = this.camera.position.clone().sub(this.controls.target);
    this.controls.target.set(x, 0.6, z);
    this.camera.position.copy(this.controls.target.clone().add(off.setLength(Math.min(off.length(), 6))));
    this.controls.update();
    this.invalidate();
  }

  // ------------------------------------------------------------ interaction
  private setPointer(e: PointerEvent) {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
  }

  /** Surface under the pointer: floor or the top of an object (for devices mounted on racks). */
  private surfaceHit(): Hit | null {
    const targets: THREE.Object3D[] = [this.floor, ...this.objectGroup.children];
    const hits = this.raycaster.intersectObjects(targets, true).filter(h => !h.object.userData.outline && isShown(h.object));
    for (const h of hits) {
      const p = h.point;
      const { w, d, h: rh } = this.dims;
      const x = clamp(round(p.x), -w / 2 + 0.1, w / 2 - 0.1), z = clamp(round(p.z), -d / 2 + 0.1, d / 2 - 0.1);
      const y = clamp(round(p.y + (h.object === this.floor ? 0.3 : 0.06)), 0.05, rh - 0.1);
      return { x, y, z };
    }
    return null;
  }

  /** Floor point (metres) under a screen position, e.g. for dropping a palette item. */
  floorPointAt(clientX: number, clientY: number): { x: number; z: number } | null {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const p = this.raycaster.ray.intersectPlane(this.floorPlane, new THREE.Vector3());
    return p ? { x: p.x, z: p.z } : null;
  }

  private showFootprint(g: THREE.Object3D, ok: boolean) {
    const box = new THREE.Box3().setFromObject(g);
    const size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
    this.footprintMesh.scale.set(Math.max(size.x, 0.1), Math.max(size.z, 0.1), 1);
    this.footprintMesh.position.set(c.x, 0.01, c.z);
    (this.footprintMesh.material as THREE.MeshBasicMaterial).color.set(ok ? 0x22c55e : 0xef4444);
    this.footprintMesh.visible = true;
    g.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh && !o.userData.outline) { const mat = m.material as THREE.MeshStandardMaterial; if (!m.userData.baseMat) m.userData.baseMat = mat; m.material = ok ? m.userData.baseMat : this.blockedMat; } });
  }
  private get blockedMat() { return this.mat('blocked', () => new THREE.MeshStandardMaterial({ color: 0xef4444, transparent: true, opacity: 0.6, emissive: 0x7f1d1d })); }

  private onDown = (e: PointerEvent) => {
    if (!e.isPrimary) return;                           // a second finger is for zooming
    this.down = { x: e.clientX, y: e.clientY, t: performance.now() };
    if (this.mode !== 'layout' || e.button !== 0) return;
    this.setPointer(e);
    const hit = this.raycaster.intersectObjects(this.objectGroup.children, true).find(h => !h.object.userData.outline && isShown(h.object));
    const g = hit && findPickRoot(hit.object);
    if (!g) return;
    const p = this.raycaster.ray.intersectPlane(this.floorPlane, new THREE.Vector3());
    if (!p) return;
    this.drag = { id: g.userData.id, g, dx: g.position.x - p.x, dz: g.position.z - p.z, last: null, moved: false };
    this.controls.enabled = false;
    this.renderer.domElement.setPointerCapture(e.pointerId);
    if (g.userData.id !== this.selectedId) { this.select(g.userData.id); this.onSelect({ type: 'object', id: g.userData.id }); }
  };
  private onMove = (e: PointerEvent) => {
    if (this.drag) {
      if (!e.isPrimary) return;
      // a tap with a finger always wobbles a little: that is not a move
      if (e.pointerType === 'touch' && !this.drag.moved && this.down && Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) < 6) return;
      this.setPointer(e);
      const p = this.raycaster.ray.intersectPlane(this.floorPlane, new THREE.Vector3());
      if (!p) return;
      const r = this.validateMove(this.drag.id, p.x + this.drag.dx, p.z + this.drag.dz);
      this.drag.g.position.x = r.x; this.drag.g.position.z = r.z; this.drag.g.rotation.y = r.rotation;
      this.drag.moved = true;
      if (r.ok) this.drag.last = r;
      this.showFootprint(this.drag.g, r.ok);
      this.renderer.domElement.style.cursor = r.ok ? 'grabbing' : 'not-allowed';
      this.applyRisk();
      this.invalidate();
      return;
    }
    if (this.mode === 'layout') {
      this.setPointer(e);
      const over = this.raycaster.intersectObjects(this.objectGroup.children, true).some(h => !h.object.userData.outline && isShown(h.object));
      this.renderer.domElement.style.cursor = over ? 'grab' : 'default';
      return;
    }
    if (this.mode === 'view' || e.pointerType === 'touch') return;
    this.setPointer(e);
    const hit = this.surfaceHit();
    this.ghost.visible = Boolean(hit);
    if (hit) this.ghost.position.set(hit.x, hit.y, hit.z);
    this.invalidate();
  };
  private onUp = (e: PointerEvent) => {
    if (!e.isPrimary) return;
    if (this.drag) {
      const dr = this.drag;
      this.drag = null;
      this.controls.enabled = true;
      this.footprintMesh.visible = false;
      this.renderer.domElement.style.cursor = 'default';
      dr.g.traverse(o => { const m = o as THREE.Mesh; if (m.userData.baseMat) m.material = m.userData.baseMat; });
      if (dr.moved) {
        // Dropped on a blocked spot: it goes back to the last free position it passed (or where it started).
        if (dr.last) this.onObjectMoved(dr.id, dr.last.x, dr.last.z, dr.last.rotation);
        else this.onObjectMoved(dr.id, NaN, NaN, NaN);
        this.down = null;
        this.invalidate();
        return;
      }
    }
    const d = this.down;
    this.down = null;
    if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6 || performance.now() - d.t > 600) return; // it was a drag
    this.setPointer(e);
    if (this.mode !== 'view') {
      // layout mode: clicking an object selects it; clicking elsewhere moves the selection
      if (this.mode === 'layout') {
        const obj = this.raycaster.intersectObjects(this.objectGroup.children, true).find(h => !h.object.userData.outline && isShown(h.object));
        const g = obj && findPickRoot(obj.object);
        if (g) { if (g.userData.id !== this.selectedId) { this.select(g.userData.id); this.onSelect({ type: 'object', id: g.userData.id }); } return; }
        this.select(null); this.onSelect(null);
        return;
      }
      const hit = this.surfaceHit();
      if (hit) this.onSurfaceClick(hit);
      return;
    }
    const hits = this.raycaster.intersectObjects([...this.deviceGroup.children, ...this.objectGroup.children], true).filter(h => !h.object.userData.outline && isShown(h.object));
    const root = hits.length ? findPickRoot(hits[0].object) : null;
    if (!root) { this.select(null); this.onSelect(null); return; }
    this.select(root.userData.id);
    this.onSelect({ type: root.userData.type, id: root.userData.id });
  };

  // ------------------------------------------------------------ rendering
  invalidate() {
    if (this.frame || this.animating) return;
    this.frame = requestAnimationFrame(() => { this.frame = 0; this.render(); });
  }

  private loop = () => {
    if (!this.animating) { this.invalidate(); return; }
    const t = performance.now() / 1000;
    for (const g of this.deviceGroup.children) for (const c of g.children) if (c.userData.critical) {
      const s = 1 + 0.35 * (0.5 + 0.5 * Math.sin(t * 4));
      c.scale.set(s, s, 1);
    }
    for (const c of this.riskGroup.children) if (c.userData.riskPulse) {
      ((c as THREE.Mesh).material as THREE.MeshBasicMaterial).opacity = 0.12 + 0.2 * (0.5 + 0.5 * Math.sin(t * 3.5));
    }
    this.render();
    requestAnimationFrame(this.loop);
  };

  private render() {
    if (this.controls.enableDamping) this.controls.update();
    // hide walls between the camera and the room so the inside is always visible
    const view = new THREE.Vector3().subVectors(this.controls.target, this.camera.position).setY(0).normalize();
    const cutSides = new Set<string>();
    for (const w of this.walls) { const cut = w.cuttable && w.normal.dot(view) >= 0.25; w.full.visible = !cut; w.stub.visible = cut; if (cut) cutSides.add(w.key); }
    const t = this.controls.target;
    for (const g of this.objectGroup.children) {
      const side = this.openingWall.get(g.userData.id);
      if (side) g.visible = !cutSides.has(side) || g.userData.id === this.drag?.id;
      // pillars between the camera and the middle of the room are cut down too
      const st = g.userData.structure as { full: THREE.Group; stub: THREE.Group } | undefined;
      if (st) { const front = (g.position.x - t.x) * view.x + (g.position.z - t.z) * view.z < -0.4 && g.userData.id !== this.drag?.id; st.full.visible = !front; st.stub.visible = front; }
    }
    this.renderer.render(this.scene, this.camera);
    this.updateLabels();
  }

  private updateLabels() {
    const { clientWidth: W, clientHeight: H } = this.container;
    const frag = document.createDocumentFragment();
    const showAll = this.devices.filter(d => d.placed).length <= 12;
    for (const dv of this.devices) {
      if (!dv.placed || (!showAll && dv.id !== this.selectedId && dv.status === 'normal')) continue;
      const p = new THREE.Vector3(dv.x, dv.y + 0.18, dv.z).project(this.camera);
      if (p.z > 1) continue;
      const el = document.createElement('div');
      el.className = 'scene-label';
      el.textContent = dv.name;
      if (dv.id === this.selectedId) el.style.outline = '1px solid #5eead4';
      el.style.left = `${((p.x + 1) / 2) * W}px`;
      el.style.top = `${((1 - p.y) / 2) * H}px`;
      frag.appendChild(el);
    }
    // Labels for equipment at risk and open doors
    for (const g of this.objectGroup.children) {
      const level = this.risk[g.userData.id], open = this.openDoors.has(g.userData.id);
      if (!level && !open) continue;
      const box = new THREE.Box3().setFromObject(g);
      const c = box.getCenter(new THREE.Vector3());
      const p = new THREE.Vector3(c.x, box.max.y + 0.25, c.z).project(this.camera);
      if (p.z > 1) continue;
      const el = document.createElement('div');
      el.className = `scene-label risk ${level ?? 'door'}`;
      el.textContent = open && g.userData.kind === 'door' ? (level ? '⚠ Door open' : 'Door open') : `⚠ ${g.userData.label || 'Equipment'} at risk`;
      el.style.left = `${((p.x + 1) / 2) * W}px`;
      el.style.top = `${((1 - p.y) / 2) * H}px`;
      frag.appendChild(el);
    }
    this.labelsEl.replaceChildren(frag);
  }

  private resize() {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.invalidate();
  }

  /** The edge of the walls and the drop marker carry the accent of the chosen theme. */
  private trim = new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.55 });
  private onTheme = () => {
    const a = token('--accent') || '#f5c542';
    this.trim.color.set(a); (this.ghost.material as THREE.MeshBasicMaterial).color.set(a);
    this.invalidate();
  };

  dispose() {
    removeEventListener('echo:theme', this.onTheme); this.trim.dispose();
    this.disposed = true;
    this.animating = false;
    cancelAnimationFrame(this.frame);
    this.ro.disconnect();
    const el = this.renderer.domElement;
    el.removeEventListener('pointerdown', this.onDown);
    el.removeEventListener('pointerup', this.onUp);
    el.removeEventListener('pointercancel', this.onUp);
    el.removeEventListener('pointermove', this.onMove);
    this.controls.dispose();
    this.doorAnim++;
    this.footprintMesh.geometry.dispose(); (this.footprintMesh.material as THREE.Material).dispose();
    for (const t of this.textures.values()) t.dispose();
    this.envTex.dispose();
    for (const x of this.roomOwned) x.dispose();
    disposeGroup(this.roomGroup); disposeGroup(this.wallGroup); disposeGroup(this.objectGroup); disposeGroup(this.deviceGroup); disposeGroup(this.riskGroup);
    for (const m of this.materials.values()) m.dispose();
    this.renderer.dispose();
    el.remove();
    this.labelsEl.remove();
  }
}

/** False when the object or any parent is hidden (e.g. a door in a cut-away wall). */
function isShown(o: THREE.Object3D | null): boolean {
  for (let cur = o; cur; cur = cur.parent) if (!cur.visible) return false;
  return true;
}
function findPickRoot(o: THREE.Object3D): THREE.Object3D | null {
  let cur: THREE.Object3D | null = o;
  while (cur) { if (cur.userData.pick) return cur.userData.pick; if (cur.userData.type) return cur; cur = cur.parent; }
  return null;
}
function disposeGroup(g: THREE.Group) {
  g.traverse(o => {
    const m = o as THREE.Mesh;
    if (m.geometry && !m.userData.shared && !m.userData.outline) m.geometry.dispose();
  });
  g.clear();
}
const round = (v: number) => Math.round(v * 20) / 20; // 5 cm snap
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Heuristic for weak devices: small screens, low memory or few cores default to low-power rendering. */
export function prefersLowPower(): boolean {
  const nav = navigator as Navigator & { deviceMemory?: number };
  return window.matchMedia('(max-width: 860px)').matches || (nav.deviceMemory ?? 8) <= 4 || (navigator.hardwareConcurrency ?? 8) <= 4;
}

// ------------------------------------------------------------ floor finishes (canvas textures)
type FloorKind = (typeof FLOOR_FINISHES)[FloorKey]['kind'];
/** Metres covered by one repeat of each finish's texture. */
const FLOOR_TILE_M: Record<FloorKind, number> = { raised: 0.6, carpet: 1.0, planks: 1.8, concrete: 2.4, terrazzo: 0.9, tile: 0.6, cork: 0.6, rubber: 1.0 };
const FLOOR_ROUGH: Record<FloorKind, number> = { raised: 0.62, carpet: 0.97, planks: 0.55, concrete: 0.62, terrazzo: 0.38, tile: 0.32, cork: 0.85, rubber: 0.92 };
function rng(seed: number) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function shade(hex: string, k: number, a = 1) {
  const c = new THREE.Color(hex);
  const f = (v: number) => Math.round(Math.max(0, Math.min(1, k >= 0 ? v + (1 - v) * k : v * (1 + k))) * 255);
  return `rgba(${f(c.r)},${f(c.g)},${f(c.b)},${a})`;
}
function drawFloor(c: CanvasRenderingContext2D, s: number, kind: FloorKind, color: string) {
  const r = rng(kind.length * 977 + color.charCodeAt(2));
  const speckle = (n: number, size: number, spread: number, alpha: number) => {
    for (let i = 0; i < n; i++) { c.fillStyle = shade(color, (r() - 0.5) * spread, alpha); c.fillRect(r() * s, r() * s, size, size); }
  };
  c.fillStyle = color; c.fillRect(0, 0, s, s);
  switch (kind) {
    case 'raised': {
      c.fillStyle = '#1d1e23'; c.fillRect(0, 0, s, s);
      const g = c.createLinearGradient(0, 0, s, s); g.addColorStop(0, 'rgba(255,255,255,0.035)'); g.addColorStop(1, 'rgba(0,0,0,0.05)');
      c.fillStyle = g; c.fillRect(6, 6, s - 12, s - 12);
      c.strokeStyle = '#0a0b0d'; c.lineWidth = 6; c.strokeRect(3, 3, s - 6, s - 6);
      c.strokeStyle = 'rgba(245,197,66,0.10)'; c.lineWidth = 2; c.strokeRect(9, 9, s - 18, s - 18);
      break;
    }
    case 'carpet': {      // 50 cm carpet tiles laid quarter-turned, fine loop texture
      const h = s / 2;
      for (let ty = 0; ty < 2; ty++) for (let tx = 0; tx < 2; tx++) {
        const vert = (tx + ty) % 2 === 0;
        c.fillStyle = shade(color, (r() - 0.5) * 0.04); c.fillRect(tx * h, ty * h, h, h);
        for (let i = 0; i < h; i += 3) { c.fillStyle = shade(color, i % 6 ? -0.035 : 0.03, 0.6); if (vert) c.fillRect(tx * h + i, ty * h, 1, h); else c.fillRect(tx * h, ty * h + i, h, 1); }
      }
      speckle(2600, 1, 0.22, 0.55);
      c.strokeStyle = shade(color, -0.18, 0.5); c.lineWidth = 1;
      for (const v of [0.5, h + 0.5]) { c.beginPath(); c.moveTo(v, 0); c.lineTo(v, s); c.moveTo(0, v); c.lineTo(s, v); c.stroke(); }
      break;
    }
    case 'planks': {      // 15 cm boards, staggered joints, per-board tone and grain
      const rows = 12, rh = s / rows;
      for (let i = 0; i < rows; i++) {
        let x = -r() * s;
        while (x < s) {
          const len = s * (0.45 + r() * 0.55);
          c.fillStyle = shade(color, (r() - 0.5) * 0.16); c.fillRect(x, i * rh, len, rh);
          for (let g = 0; g < 7; g++) { c.fillStyle = shade(color, -0.12 - r() * 0.1, 0.22); c.fillRect(x, i * rh + r() * rh, len, 1); }
          c.fillStyle = shade(color, -0.35, 0.7); c.fillRect(x, i * rh, 1.5, rh);
          x += len;
        }
        c.fillStyle = shade(color, -0.32, 0.75); c.fillRect(0, i * rh, s, 1.2);
      }
      break;
    }
    case 'concrete': {
      for (let i = 0; i < 60; i++) { const g = c.createRadialGradient(r() * s, r() * s, 0, r() * s, r() * s, 20 + r() * 60); g.addColorStop(0, shade(color, (r() - 0.5) * 0.12, 0.35)); g.addColorStop(1, shade(color, 0, 0)); c.fillStyle = g; c.fillRect(0, 0, s, s); }
      speckle(1800, 1, 0.3, 0.35);
      c.fillStyle = shade(color, -0.2, 0.35); c.fillRect(0, 0, s, 1); c.fillRect(0, 0, 1, s);   // saw-cut joints
      break;
    }
    case 'terrazzo': {
      const chips = ['#e9e4da', '#8f8a80', '#c9b49a', '#6f767c', '#d7c6b0'];
      for (let i = 0; i < 900; i++) { c.fillStyle = chips[Math.floor(r() * chips.length)]; const z = 1 + r() * 4; c.beginPath(); c.ellipse(r() * s, r() * s, z, z * (0.5 + r() * 0.5), r() * 3, 0, Math.PI * 2); c.fill(); }
      speckle(600, 1, 0.3, 0.5);
      break;
    }
    case 'tile': {        // 30 cm tiles with grout
      const t = s / 2;
      for (let ty = 0; ty < 2; ty++) for (let tx = 0; tx < 2; tx++) { c.fillStyle = shade(color, (r() - 0.5) * 0.05); c.fillRect(tx * t, ty * t, t, t); }
      speckle(500, 1, 0.12, 0.4);
      c.fillStyle = shade(color, -0.22); for (const v of [0, t]) { c.fillRect(v, 0, 2, s); c.fillRect(0, v, s, 2); }
      break;
    }
    case 'cork': speckle(9000, 1.5, 0.45, 0.7); break;
    case 'rubber': { speckle(2400, 1.5, 0.25, 0.5); const fl = ['#9aa3ae', '#6b7480', '#c9a43e']; for (let i = 0; i < 260; i++) { c.fillStyle = fl[i % 3]; c.fillRect(r() * s, r() * s, 1.5, 1.5); } break; }
  }
}
