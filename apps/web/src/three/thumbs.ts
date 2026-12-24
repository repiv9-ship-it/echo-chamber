/**
 * Library thumbnails: each catalogue item rendered once, on request, by one shared offscreen renderer
 * (a few per frame, only for items scrolled into view), and kept as a data URL for the rest of the session.
 */
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { kitItem, kitNow, loadKit } from './catalog';

const SIZE = 112;
const done = new Map<string, string>();
const waiting = new Map<string, Set<(url: string) => void>>();
let ctx: { r: THREE.WebGLRenderer; scene: THREE.Scene; cam: THREE.PerspectiveCamera } | null = null;
let scheduled = false;

function setup() {
  const r = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  r.setSize(SIZE, SIZE, false);
  r.setPixelRatio(1);
  r.outputColorSpace = THREE.SRGBColorSpace;
  r.toneMapping = THREE.NeutralToneMapping;
  const scene = new THREE.Scene();
  const pm = new THREE.PMREMGenerator(r);
  scene.environment = pm.fromScene(new RoomEnvironment(), 0.035).texture;
  scene.environmentIntensity = 0.5;
  pm.dispose();
  scene.add(new THREE.HemisphereLight(0xe6eef8, 0xcfc6b6, 0.9));
  const sun = new THREE.DirectionalLight(0xfff1dc, 2.2); sun.position.set(-3, 5, 4); scene.add(sun);
  ctx = { r, scene, cam: new THREE.PerspectiveCamera(28, 1, 0.01, 100) };
}

function renderOne(id: string): string {
  if (!ctx) setup();
  const { r, scene, cam } = ctx!;
  const item = kitItem(id), k = kitNow();
  if (!item || !k) return '';
  const mats = k.kitMaterials(), accent = new THREE.Color(k.PALETTE[item.def.accent ?? ''] ?? item.def.accent ?? '#8a8f96');
  const g = new THREE.Group();
  for (const p of item.parts) {
    let m: THREE.Mesh;
    if (p.accent) { const im = new THREE.InstancedMesh(p.geometry, mats[p.cls], 1); im.setMatrixAt(0, new THREE.Matrix4()); im.setColorAt(0, accent); m = im; }
    else m = new THREE.Mesh(p.geometry, mats[p.cls]);
    g.add(m);
  }
  scene.add(g);
  const box = item.box.clone(), c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
  const rad = Math.max(0.05, size.length() / 2);
  const dist = rad / Math.sin(THREE.MathUtils.degToRad(cam.fov / 2)) * 1.02;
  cam.position.copy(c).add(new THREE.Vector3(0.62, 0.48, 0.92).normalize().multiplyScalar(dist));
  cam.near = dist / 50; cam.far = dist * 4; cam.updateProjectionMatrix();
  cam.lookAt(c);
  r.render(scene, cam);
  const url = r.domElement.toDataURL('image/png');
  scene.remove(g);
  return url;
}

function pump() {
  scheduled = false;
  if (!kitNow()) { loadKit().then(schedule, () => {}); return; }
  const t0 = performance.now();
  for (const [id, cbs] of waiting) {
    if (performance.now() - t0 > 12) break;
    let url = '';
    try { url = renderOne(id); } catch (e) { console.warn('thumbnail failed', id, e); }
    done.set(id, url);
    waiting.delete(id);
    for (const cb of cbs) cb(url);
  }
  if (waiting.size) schedule();
}
function schedule() { if (!scheduled) { scheduled = true; requestAnimationFrame(pump); } }

/** Asks for an item's thumbnail; cb gets a data URL (or '' if it could not be drawn). Returns a cancel function. */
export function requestThumb(id: string, cb: (url: string) => void): () => void {
  const hit = done.get(id);
  if (hit !== undefined) { cb(hit); return () => {}; }
  let set = waiting.get(id);
  if (!set) waiting.set(id, (set = new Set()));
  set.add(cb);
  schedule();
  return () => { const s = waiting.get(id); s?.delete(cb); if (s && !s.size) waiting.delete(id); };
}
