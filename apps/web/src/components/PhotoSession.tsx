import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { PHOTO_TYPES, type PhotoFloor, type PhotoScan, type PhotoType } from '@echo/shared';
import { api, ApiError } from '../lib/api';
import { shotFrom, shotFromFile, type Shot } from '../lib/photo-capture';
import { arrange, fromSquare, mergeScans, needsCheck, photoTypeName, PHOTO_MODELS, PHOTO_VIEWS, poseOf, type ModelSize, type PhotoView, type Placed } from '../lib/photo-room';
import { corners, type LayoutObj, type RoomDims } from '../lib/layout';
import { FLOOR_FINISHES, type Area, type RoomPlan } from '../lib/plan';
import { materialIcon } from '../lib/materials';
import { catalogEntry, loadKit } from '../three/catalog';
import { OBJECT_DEFAULTS } from '../three/RoomScene';
import type { ObjectKind } from '../lib/types';
import { AssetIcon } from './AssetIcon';
import { MaterialIcon } from './MaterialIcon';
import { Icon } from './icons';
import { Modal, toast, toastError } from './ui';

/**
 * Guided photo session: room size → one photo per wall (corners optional) → review → the layout editor, unsaved.
 * Photos stay in this browser tab; each is sent once to the server for analysis and is not stored.
 */
type Photo = Shot & { key: number; state: 'reading' | 'done' | 'failed'; scan?: PhotoScan; error?: string };
export interface PhotoBuild { placed: Placed[]; w: number; d: number; sizeChanged: boolean;
  /** how the size is known */
  size: NonNullable<RoomPlan['size']>; floor: PhotoFloor | null; replace: boolean;
  /** the areas that still fit; a new size or a replaced layout can leave some behind */
  areas: Area[] }

const isWall = (v: PhotoView) => v.startsWith('wall');
const num = (v: PhotoView) => Number(v.slice(-1));
const viewName = (v: PhotoView) => (isWall(v) ? `Wall ${num(v)}` : `Corner ${num(v)}–${(num(v) % 4) + 1}`);
const guide = (v: PhotoView) => (isWall(v)
  ? `Stand with your back against wall ${((num(v) + 1) % 4) + 1}, in the middle, and face wall ${num(v)}.`
  : `Stand in the opposite corner and face the corner between walls ${num(v)} and ${(num(v) % 4) + 1}.`);

function sizeOf(m: { kind?: string; item?: string }): ModelSize | null {
  if (m.kind) {
    const d = OBJECT_DEFAULTS[m.kind as ObjectKind];
    return { kind: m.kind as ModelSize['kind'], name: d.label, w: d.w, d: d.d, h: d.h, mount: m.kind === 'door' || m.kind === 'window' ? 'wall' : 'floor', elev: 0, surface: null };
  }
  const e = catalogEntry(m.item!);
  return e && { kind: 'item', item: e.id, name: e.name, w: e.w, d: e.d, h: e.h, mount: e.mount as ModelSize['mount'], elev: e.elev || 1.2, surface: e.surface };
}

export function PhotoSession({ roomId, dims, sizeFrom, existing, onBuild, onClose }: { roomId: string; dims: RoomDims; sizeFrom?: RoomPlan['size']; existing: LayoutObj[]; onBuild: (b: PhotoBuild) => void; onClose: () => void }) {
  const [step, setStep] = useState<'size' | 'shoot' | 'review'>('size');
  // measured by someone, or worked out from the photos (fixed: the person corrected the estimate in the review)
  const [mode, setMode] = useState<'measured' | 'estimate'>(sizeFrom?.from === 'photos' ? 'estimate' : 'measured'), [fixed, setFixed] = useState<{ w?: number; d?: number }>({});
  const [mw, setW] = useState(dims.w), [md, setD] = useState(dims.d);
  const [photos, setPhotos] = useState<Partial<Record<PhotoView, Photo>>>({});
  const [view, setView] = useState<PhotoView>('wall-1');
  const [kit, setKit] = useState(false);
  const [types, setTypes] = useState<Record<string, PhotoType>>({}), [off, setOff] = useState<Record<string, boolean>>({});
  const [replace, setReplace] = useState(existing.length === 0);
  const [leaving, setLeaving] = useState(false);
  const queue = useRef<Promise<void>>(Promise.resolve()), alive = useRef(true), seq = useRef(0), current = useRef<Partial<Record<PhotoView, number>>>({});
  const [ai, setAi] = useState<string[]>([]);           // who may receive the photos
  const cameraOn = useRef(false);                       // once started, the camera comes back by itself for the next wall

  useEffect(() => {
    alive.current = true;
    api<{ photoProviders?: string[] }>('/api/ai/status').then(s => { if (alive.current) setAi(s.photoProviders ?? []); }, () => {});
    loadKit().then(() => { if (alive.current) setKit(true); }, toastError);
    return () => { alive.current = false; };
  }, []);

  // Escape or a click outside must not throw the photos away. The callback never changes, so the dialog keeps its focus.
  const count = Object.keys(photos).length, close = useRef(() => {});
  close.current = () => { if (count) setLeaving(true); else onClose(); };
  const requestClose = useCallback(() => close.current(), []);

  const forgetEdits = () => { setTypes({}); setOff({}); };   // the found objects are renumbered when photos or size change

  /** Photos are read one after the other, in the background, while the next one is being taken. */
  function read(v: PhotoView, shot: Shot, key: number) {
    const still = () => alive.current && current.current[v] === key;
    queue.current = queue.current.then(async () => {
      if (!still()) return;
      let patch: Partial<Photo>;
      try {
        const send = () => api<{ scan: PhotoScan }>(`/api/rooms/${roomId}/photo-scan`, { body: { image: shot.base64 } });
        // the AI allows so many words a minute: wait for the next minute instead of asking the user to retry
        const { scan } = await send().catch(async e => {
          const wait = e instanceof ApiError && e.code === 'ai_rate_limited' ? Number(/in (\d+) s/.exec(e.message)?.[1] ?? NaN) : NaN;
          if (!(wait <= 90)) throw e;
          await new Promise(r => setTimeout(r, (wait + 1) * 1000));
          if (!still()) throw e;
          return send();
        });
        patch = { state: 'done', scan: fromSquare(scan, shot.width, shot.height) };
      }
      catch (e) { patch = { state: 'failed', error: e instanceof Error ? e.message : String(e) }; }
      if (still()) setPhotos(p => ({ ...p, [v]: { ...p[v]!, ...patch } }));
    });
  }
  function take(v: PhotoView, shot: Shot) {
    const key = ++seq.current;
    current.current[v] = key;
    forgetEdits();
    const next = { ...photos, [v]: { ...shot, key, state: 'reading' as const } };
    setPhotos(p => ({ ...p, [v]: { ...shot, key, state: 'reading' as const } }));
    read(v, shot, key);
    // move on to the next wall, unless this photo needs a second look
    const todo = PHOTO_VIEWS.find(x => isWall(x) && !next[x]);
    if (!shot.warning && todo) setView(todo);
  }
  function retry(v: PhotoView) {
    const p = photos[v]!;
    setPhotos(s => ({ ...s, [v]: { ...p, state: 'reading', error: undefined } }));
    read(v, p, p.key);
  }
  function drop(v: PhotoView) { delete current.current[v]; forgetEdits(); setPhotos(({ [v]: _gone, ...rest }) => rest); }

  const list = PHOTO_VIEWS.filter(v => photos[v]).map(v => ({ view: v, p: photos[v]! }));
  const reading = list.filter(x => x.p.state === 'reading').length, failed = list.filter(x => x.p.state === 'failed'), done = list.filter(x => x.p.state === 'done');
  const notRoom = done.filter(x => !x.p.scan!.isRoom);
  const scanned = useMemo(() => list.filter(x => x.p.scan).map(x => ({ view: x.view, width: x.p.width, height: x.p.height, scan: x.p.scan!, focal: x.p.focal })), [photos]); // eslint-disable-line react-hooks/exhaustive-deps
  const h = dims.h ?? 3;
  // first the size (when nobody measured it), rounded to 10 cm; then where everything stands in a room of that size
  const guess = useMemo(() => { if (mode === 'measured') return null; const m = mergeScans(scanned, { w: 5.5, d: 5.5, h }, false), r = (v: number) => Math.min(50, Math.max(2, Math.round(v * 10) / 10)); return m.err && { w: r(m.room.w), d: r(m.room.d), err: m.err }; }, [mode, scanned, h]);
  const w = mode === 'measured' ? mw : fixed.w ?? guess?.w ?? dims.w, d = mode === 'measured' ? md : fixed.d ?? guess?.d ?? dims.d;
  const okSize = w >= 2 && d >= 2 && w <= 50 && d <= 50;
  const sizeChanged = Math.abs(w - dims.w) > 0.01 || Math.abs(d - dims.d) > 0.01;
  const vague = guess && !(fixed.w && fixed.d) && Math.max(guess.err.w / guess.w, guess.err.d / guess.d) > 0.35;
  const merged = useMemo(() => mergeScans(scanned, { w, d, h }), [scanned, w, d, h]);
  const areas = !sizeChanged ? dims.areas ?? [] : replace ? [] : (dims.areas ?? []).filter(a => a.pts.every(([x, z]) => Math.abs(x) <= w / 2 + 0.05 && Math.abs(z) <= d / 2 + 0.05));
  const lostAreas = (dims.areas?.length ?? 0) - areas.length;
  const target: RoomDims = sizeChanged ? { w, d, h: dims.h, areas } : dims;
  const draft = useMemo(() => (step === 'review' && kit
    ? arrange(merged.found.filter(f => !off[f.id]).map(f => ({ ...f, type: types[f.id] ?? f.type })), target, replace ? [] : existing, sizeOf)
    : { placed: [], skipped: [] }), [step, kit, merged, off, types, replace]); // eslint-disable-line react-hooks/exhaustive-deps

  const walls = PHOTO_VIEWS.filter(v => isWall(v) && photos[v]?.scan?.isRoom).length;
  const steps = ['size', 'shoot', 'review'] as const;
  const foot = leaving ? <>
    <span className="small" style={{ marginRight: 'auto', alignSelf: 'center' }}>Leave and lose the {count} photo{count > 1 ? 's' : ''}?</span>
    <button className="btn" onClick={() => setLeaving(false)}>Keep going</button>
    <button className="btn danger" onClick={onClose}>Leave</button>
  </> : step === 'size' ? <>
    <button className="btn" onClick={requestClose}>Cancel</button>
    <button className="btn primary" disabled={mode === 'measured' && !okSize} onClick={() => setStep('shoot')}>{count ? 'Back to the photos' : 'Start taking photos'}</button>
  </> : step === 'shoot' ? <>
    <button className="btn" onClick={() => setStep('size')}>Back</button>
    <button className="btn primary" disabled={!done.length || reading > 0} onClick={() => setStep('review')}>
      {reading > 0 ? <><span className="spinner" />Reading {reading} photo{reading > 1 ? 's' : ''}…</> : `Review the room (${walls} of 4 walls)`}</button>
  </> : <>
    <button className="btn" onClick={() => setStep('shoot')}>Back to the photos</button>
    <button className="btn primary" disabled={!draft.placed.length || !okSize} onClick={() => onBuild({ placed: draft.placed, w, d, sizeChanged, size: mode === 'measured' || (fixed.w && fixed.d) ? { from: 'measured' } : { from: 'photos', err: guess ? Math.max(fixed.w ? 0 : guess.err.w, fixed.d ? 0 : guess.err.d) : undefined }, floor: merged.floor, replace, areas })}>Open in the editor ({draft.placed.length})</button>
  </>;

  return (
    <Modal wide title="Build the room from photos" onClose={requestClose} footer={foot}>
      <div className="stack photo-session">
        <ol className="ps-steps">{steps.map((s, i) => <li key={s} aria-current={s === step ? 'step' : undefined} className={s === step ? 'on' : steps.indexOf(step) > i ? 'done' : ''}>{i + 1}. {s === 'size' ? 'Room size' : s === 'shoot' ? 'Photos' : 'Review'}</li>)}</ol>

        {step === 'size' && <div className="ps-cols">
          <div className="stack">
            <fieldset className="ps-mode">
              <legend>How big is the room?</legend>
              <label><input type="radio" name="ps-size" checked={mode === 'measured'} onChange={() => { setMode('measured'); forgetEdits(); }} /> I measured it <span className="faint small">most accurate</span></label>
              <label><input type="radio" name="ps-size" checked={mode === 'estimate'} onChange={() => { setMode('estimate'); forgetEdits(); }} /> Estimate it from the photos <span className="faint small">usually within 10–20 %</span></label>
            </fieldset>
            {mode === 'estimate' ? <div className="muted small">The size is worked out from the doors, the ceiling height ({h} m in the room settings) and how you hold the phone. Photograph all four walls with the floor visible, and a closed door if there is one. You see the result and its error range before anything is built.</div> : <div className="form-grid">
              <label className="field"><span>Length of walls 1 and 3 (m)</span><input className="input" type="number" min={2} max={50} step={0.1} value={mw || ''} onChange={e => { setW(Number(e.target.value)); forgetEdits(); }} /></label>
              <label className="field"><span>Length of walls 2 and 4 (m)</span><input className="input" type="number" min={2} max={50} step={0.1} value={md || ''} onChange={e => { setD(Number(e.target.value)); forgetEdits(); }} /></label>
            </div>}
            {mode === 'measured' && !okSize && <div className="notice warn small"><Icon name="alert" /><span>Each side must be between 2 and 50 m.</span></div>}
            <div className="faint small">Wall 1 is the top of the plan. The others follow clockwise, to your right as you face wall 1.</div>
            <div className="notice small"><Icon name="shield" /><span>Each photo is sent to {ai.length ? ai.join(', or if it is at its limit, to ') : 'an AI provider'} to recognise the furniture. Echo Chamber does not store it, and its location data is removed first. Keep people, screens and documents out of the picture.{ai.includes('Google Gemini') && ' On its free plan, Google may use pictures to improve its products.'}</span></div>
          </div>
          {okSize && <MiniPlan w={w} d={d} />}
        </div>}

        {step === 'shoot' && <>
          <div className="ps-views" role="group" aria-label="Photos to take">
            {PHOTO_VIEWS.map(v => {
              const p = photos[v], warn = p?.warning || p?.scan?.isRoom === false;
              return (
                <button key={v} className={`${v === view ? 'on' : ''} ${isWall(v) ? '' : 'opt'}`} aria-pressed={v === view} onClick={() => setView(v)}>
                  <span className="ps-thumb">
                    {p ? <img src={p.url} alt="" /> : <Icon name="plus" size={16} />}
                    {p && <span className={`ps-state ${p.state} ${warn ? 'warn' : ''}`}>{p.state === 'reading' ? <span className="spinner" /> : <Icon name={p.state === 'failed' || warn ? 'alert' : 'check'} size={12} />}</span>}
                  </span>
                  {viewName(v)}{!isWall(v) && <span className="faint">optional</span>}
                </button>);
            })}
          </div>
          <div><strong>{viewName(view)}.</strong> {guide(view)}</div>
          <div className="ps-cols">
            <Shoot key={view} view={view} photo={photos[view]} cameraOn={cameraOn} onShot={s => take(view, s)} onRetry={() => retry(view)} onRemove={() => drop(view)} />
            <div className="stack">
              <ul className="small muted ps-tips">
                <li>Hold the phone sideways, at chest height.</li>
                <li>Get the floor in the picture, and both ends of the wall if you can.</li>
                <li>Furniture in the way? Stand right in front of it.</li>
                <li>Turn on the lights and hold still.</li>
              </ul>
              <MiniPlan w={w} d={d} view={view} />
            </div>
          </div>
        </>}

        {step === 'review' && <>
          {failed.length > 0 && <div className="notice warn small"><Icon name="alert" /><span>{failed.map(x => viewName(x.view)).join(', ')} could not be read, so things there may be missing.</span></div>}
          {notRoom.length > 0 && <div className="notice warn small"><Icon name="alert" /><span>{notRoom.map(x => viewName(x.view)).join(', ')} did not look like a room and was ignored.</span></div>}
          {walls < 4 && <div className="notice warn small"><Icon name="alert" /><span>Only {walls} of 4 walls photographed. Things may be missing and positions are less certain.</span></div>}
          <div className="ps-cols">
            <div className="stack">
              <MiniPlan w={w} d={d} placed={draft.placed} existing={replace ? [] : existing} outline={target.outline} />
              {mode === 'estimate' && guess && <div className="ps-size">
                <strong>Room size, estimated from the photos</strong>
                <div className="form-grid">
                  {(['w', 'd'] as const).map(k => <label key={k} className="field"><span>{k === 'w' ? 'Walls 1 and 3' : 'Walls 2 and 4'} (m) {fixed[k] ? <span className="badge ok">measured</span> : <span className="badge outline">± {guess.err[k].toFixed(1)}</span>}</span>
                    <input className="input" type="number" min={2} max={50} step={0.1} value={k === 'w' ? w : d} onChange={e => { const v = Number(e.target.value); setFixed(f => ({ ...f, [k]: v || undefined })); }} /></label>)}
                </div>
                <div className="faint small">Type a size here if you can measure one: everything moves to match.</div>
              </div>}
              {vague && <div className="notice warn small"><Icon name="alert" /><span>The photos do not show enough to know the size well. Measure at least one wall, or retake photos with the floor and a door in the picture.</span></div>}
              <div className="faint small">Positions are estimates. You can drag, change or remove everything in the editor, and nothing is saved until you save the layout there.</div>
              {lostAreas > 0 && <div className="small muted">{lostAreas} area{lostAreas > 1 ? 's' : ''} of the old plan will be removed because the room size changed.</div>}
              {merged.floor && <div className="small">Floor: {FLOOR_FINISHES[merged.floor].name}</div>}
              {existing.length > 0 && <fieldset className="ps-mode small">
                <legend>The room already has {existing.length} object{existing.length > 1 ? 's' : ''}</legend>
                <label><input type="radio" name="ps-mode" checked={!replace} onChange={() => setReplace(false)} /> Keep them and add these (some may appear twice)</label>
                <label><input type="radio" name="ps-mode" checked={replace} onChange={() => setReplace(true)} /> Replace them with these</label>
              </fieldset>}
            </div>
            <div className="stack" style={{ minWidth: 0 }}>
              <div className="row" style={{ justifyContent: 'space-between' }}><strong>Found in the photos</strong><span className="faint small">{draft.placed.length} of {merged.found.length} placed</span></div>
              {!merged.found.length && <div className="muted">Nothing was recognised. Go back and retake the photos with more light, or from further away.</div>}
              {!kit && <div className="faint small row"><span className="spinner" />Loading the catalogue…</div>}
              <ul className="ps-list">
                {merged.found.map(f => {
                  const type = types[f.id] ?? f.type, m = PHOTO_MODELS[type], p = draft.placed.find(x => x.found.id === f.id);
                  const skipped = draft.skipped.some(x => x.id === f.id), seen = f.seen[0], photo = photos[seen.view];
                  const away = p && m.mount !== 'surface' && m.mount !== 'ceiling' && m.mount !== 'wall' && nearestWalls(p, w, d);
                  const entry = m.items && kit ? catalogEntry(p?.model.item ?? m.items[0]) : null;
                  return (
                    <li key={f.id} className={off[f.id] ? 'off' : ''}>
                      <input type="checkbox" aria-label={`Include ${photoTypeName(type)}`} checked={!off[f.id]} onChange={e => { const v = !e.target.checked; setOff(o => ({ ...o, [f.id]: v })); }} />
                      {photo && <Crop photo={photo} box={seen.box} />}
                      <span className="ps-ico">{m.kind ? <AssetIcon kind={m.kind as ObjectKind} /> : entry ? <MaterialIcon name={materialIcon(entry)} size={18} /> : null}</span>
                      <select className="input" aria-label="Type" value={type} onChange={e => { const v = e.target.value as PhotoType; setTypes(t => ({ ...t, [f.id]: v })); }}>
                        {(Object.keys(PHOTO_TYPES) as PhotoType[]).map(t => <option key={t} value={t}>{photoTypeName(t)}</option>)}
                      </select>
                      <span className="small faint ps-note">{off[f.id] ? 'Left out' : skipped ? <span className="badge warning">{m.mount === 'surface' ? 'No table under it' : type === 'rack' ? 'Counted twice' : 'No free spot'}</span>
                        : <>{p && needsCheck(p) && <span className="badge warning">Check</span>} {f.err ? `± ${f.err.toFixed(1)} m` : ''}</>}{away && !off[f.id] && <span className="ps-away">{away}</span>}</span>
                    </li>);
                })}
              </ul>
            </div>
          </div>
        </>}
      </div>
    </Modal>
  );
}

/** Live camera when the browser allows it, otherwise (or by choice) the phone's camera app or an existing picture. */
function Shoot({ view, photo, cameraOn, onShot, onRetry, onRemove }: { view: PhotoView; photo?: Photo; cameraOn: RefObject<boolean>; onShot: (s: Shot) => void; onRetry: () => void; onRemove: () => void }) {
  const video = useRef<HTMLVideoElement>(null), stream = useRef<MediaStream | null>(null), gone = useRef(false);
  const [live, setLive] = useState(false), [busy, setBusy] = useState(false), [note, setNote] = useState<string | null>(null);
  const canLive = Boolean(navigator.mediaDevices?.getUserMedia);   // needs https or localhost
  const stop = () => { stream.current?.getTracks().forEach(t => t.stop()); stream.current = null; };

  async function start() {
    setNote(null);
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } } });
      if (gone.current) { s.getTracks().forEach(t => t.stop()); return; }
      stop();
      stream.current = s; cameraOn.current = true;
      setLive(true);
    } catch (e) {
      cameraOn.current = false;
      if (!gone.current) setNote((e as Error)?.name === 'NotAllowedError' ? 'Camera access was refused. Allow it in the browser, or choose a picture instead.' : 'No camera is available here. Choose a picture instead.');
    }
  }
  useEffect(() => {
    gone.current = false;
    if (cameraOn.current && !photo) void start();
    return () => { gone.current = true; stop(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!live || !video.current) return;
    video.current.srcObject = stream.current;
    void video.current.play().catch(() => {});
  }, [live]);

  async function shoot(make: () => Shot | Promise<Shot>) {
    setBusy(true);
    try {
      const s = await make();
      if (gone.current) return;
      stop(); setLive(false);
      onShot(s);
    } catch (e) { toastError(e); } finally { if (!gone.current) setBusy(false); }
  }
  const pick = (capture: boolean) => (
    <label className={`btn ${capture ? 'primary' : ''}`}>
      <Icon name={capture ? 'eye' : 'upload'} size={14} />{capture ? 'Take photo' : 'Choose a picture'}
      <input type="file" accept="image/*" {...(capture ? { capture: 'environment' as const } : {})} className="sr-file" onChange={e => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (!f) return;
        if (f.size > 40e6) toast('That picture is too large (40 MB at most).', 'error');
        else void shoot(() => shotFromFile(f));
      }} />
    </label>);

  return (
    <div className="stack" style={{ minWidth: 0 }}>
      <div className="ps-frame">
        {live ? <><video ref={video} muted playsInline aria-label={`Camera, facing ${viewName(view)}`} /><span className="ps-guide" aria-hidden><i>the floor should show below this line</i></span></>
          : photo ? <img src={photo.url} alt={`Photo of ${viewName(view)}`} /> : <span>{busy ? 'Preparing the photo…' : 'No photo yet'}</span>}
      </div>
      {photo && !live && <>
        {photo.warning && <div className="notice warn small"><Icon name="alert" /><span>{photo.warning}</span></div>}
        {photo.state === 'reading' && <div className="small muted row"><span className="spinner" />Reading the photo, which can take up to a minute. You can take the next one meanwhile.</div>}
        {photo.state === 'failed' && <div className="notice crit small"><Icon name="alert" /><span style={{ flex: 1 }}>{photo.error}</span><button className="btn sm" onClick={onRetry}>Try again</button></div>}
        {photo.scan && (photo.scan.isRoom ? <div className="small muted">{photo.scan.items.length} thing{photo.scan.items.length === 1 ? '' : 's'} recognised.</div>
          : <div className="notice warn small"><Icon name="alert" /><span>This does not look like the inside of a room. Retake it.</span></div>)}
      </>}
      {note && <div className="notice warn small"><Icon name="alert" /><span>{note}</span></div>}
      <div className="btn-row">
        {live ? <button className="btn primary" disabled={busy} onClick={() => shoot(() => shotFrom(video.current!, video.current!.videoWidth, video.current!.videoHeight))}>Take photo</button>
          : canLive ? <button className="btn primary" disabled={busy} onClick={start}>{photo ? 'Retake with camera' : 'Open camera'}</button> : pick(true)}
        {pick(false)}
        {photo && !live && <button className="btn ghost" onClick={onRemove}><Icon name="trash" size={14} />Remove</button>}
      </div>
    </div>
  );
}

/** "0.0 m from wall 1, 1.2 m from wall 4": the two closest walls. */
function nearestWalls(o: LayoutObj, w: number, d: number) {
  const c = corners(o), x = c.map(p => p[0]), z = c.map(p => p[1]);
  return [z.map(v => v + d / 2), x.map(v => w / 2 - v), z.map(v => d / 2 - v), x.map(v => v + w / 2)].map((g, i) => ({ n: i + 1, m: Math.max(0, Math.min(...g)) }))
    .sort((a, b) => a.m - b.m).slice(0, 2).map(g => (g.m < 0.06 ? `at wall ${g.n}` : `${g.m.toFixed(1)} m from wall ${g.n}`)).join(', ');
}

/** The part of the photo where the object was seen. */
function Crop({ photo, box }: { photo: Shot; box: [number, number, number, number] }) {
  const W = photo.width, H = photo.height, bw = ((box[2] - box[0]) / 1000) * W, bh = ((box[3] - box[1]) / 1000) * H, s = Math.max(bw, bh) * 1.1;
  const cx = ((box[0] + box[2]) / 2000) * W, cy = ((box[1] + box[3]) / 2000) * H;
  return <svg className="ps-crop" viewBox={`${cx - s / 2} ${cy - s / 2} ${s} ${s}`} aria-hidden><image href={photo.url} width={W} height={H} /></svg>;
}

/** The room from above with numbered walls: where to stand for a photo, or the draft so far. */
function MiniPlan({ w, d, view, placed = [], existing = [], outline }: { w: number; d: number; view?: PhotoView; placed?: Placed[]; existing?: LayoutObj[]; outline?: [number, number][] | null }) {
  const m = Math.max(w, d) * 0.12, fs = Math.max(w, d) * 0.055, pose = view ? poseOf(view, w, d) : null, wall = view && isWall(view) ? num(view) : 0;
  const box: [number, number][] = [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]];
  const names: [number, number][] = [[0, -d / 2 - m / 2], [w / 2 + m / 2, 0], [0, d / 2 + m / 2], [-w / 2 - m / 2, 0]];
  const pts = (p: number[][]) => p.map(c => c.join(',')).join(' ');
  const cone = pose && [pose.at, ...[-0.55, 0.55].map(a => [0, 1].map(i => pose.at[i] + (pose.dir[i] + pose.right[i] * a) * pose.dist * 0.92))];
  return (
    <svg className="ps-plan" viewBox={`${-w / 2 - m} ${-d / 2 - m} ${w + 2 * m} ${d + 2 * m}`} role="img" aria-label={view ? guide(view) : 'Plan of the room'}>
      <polygon className="floor" points={pts(outline?.length ? outline : box)} />
      {cone && <polygon className="cone" points={pts(cone)} />}
      {existing.map(o => <polygon key={o.id} className="old" points={pts(corners(o))} />)}
      {placed.map(o => <polygon key={o.id} className={needsCheck(o) ? 'new check' : 'new'} points={pts(corners(o))}><title>{photoTypeName(o.found.type)}</title></polygon>)}
      {box.map((a, i) => { const b = box[(i + 1) % 4]; return <line key={i} className={wall === i + 1 ? 'wall on' : 'wall'} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />; })}
      {names.map((p, i) => <text key={i} x={p[0]} y={p[1]} fontSize={fs} textAnchor="middle" dominantBaseline="central" className={wall === i + 1 ? 'on' : ''}>{i + 1}</text>)}
      {pose && <circle className="cam" cx={pose.at[0]} cy={pose.at[1]} r={fs * 0.5} />}
    </svg>
  );
}
