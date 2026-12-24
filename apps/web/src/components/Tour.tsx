/** Guided tour: opens the real screens and points at the real buttons. Progress is saved with the account. */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth, useWorkspace } from '../lib/workspace';
import { useIsMobile } from '../lib/use-mobile';
import type { TourState } from '../lib/types';
import { Icon } from './icons';

export interface TourStep { id: string; title: string; text: string; to: string; target?: string }
/** The screens that exist decide some steps: without a room, the room steps show where rooms are made. */
export function tourSteps(p: { roomId: string | null; deviceId: string | null; canEdit: boolean }): TourStep[] {
  const room = p.roomId ? `/rooms/${p.roomId}` : '/infrastructure', no = p.roomId ? '' : ' You see this once you have made a room.';
  const steps: TourStep[] = [
    { id: 'dashboard', title: 'Your dashboard', to: '/', target: 'dashboard', text: 'The state of everything at a glance. The line under the greeting tells you whether something needs you. Click any number to open the details.' },
    { id: 'rooms', title: 'Buildings and rooms', to: '/infrastructure', target: 'new-room', text: 'Start with a building, then add its rooms with their real size in metres. Devices, alerts and door access all belong to a room.' },
    { id: 'photos', title: 'Build a room from pictures', to: room, target: p.roomId ? 'photo-build' : 'new-room', text: `Take a few photos from different corners. Echo Chamber finds the furniture, doors and windows, estimates where they stand, and lets you check everything before it is saved.${no}` },
    { id: 'editor', title: 'Arrange the 3D room', to: room, target: p.roomId ? 'edit-layout' : 'new-room', text: `Drag furniture on the plan or in 3D. Objects stop at walls and at each other, and small things rest on tables. Works with a finger too.${no}` },
    { id: 'devices', title: 'Add a device', to: '/devices', target: 'add-device', text: 'A device is a small board with sensors. This button opens an assistant that leads you from choosing the board to the first reading.' },
    { id: 'connect', title: 'Wire it and connect it', to: '/devices/setup', target: 'setup-steps', text: 'Five steps: choose the parts, follow the wiring picture for your board, enter the Wi-Fi, upload over USB, and check that readings arrive.' },
    { id: 'metrics', title: 'Watch live readings', to: '/monitoring', target: 'monitoring', text: 'Every sensor, live, with its normal range. Green is normal, amber is a warning, red is critical.' },
    { id: 'rules', title: 'Set the limits', to: p.deviceId ? `/devices/${p.deviceId}?tab=thresholds` : '/devices', target: p.deviceId ? 'thresholds' : 'add-device', text: `Each sensor has its own limits. When a reading passes one, an alert opens by itself, and it closes when things are back to normal.${p.deviceId ? '' : ' You find them on the page of each device.'}` },
    { id: 'alerts', title: 'Alerts and notifications', to: '/incidents', target: 'incidents', text: 'Open alerts, the worst first. Take one on, write what you did, and close it. Critical ones can also reach your phone: turn that on in Settings.' },
    { id: 'permissions', title: 'Who may enter which room', to: '/access?tab=rooms', target: 'access-tabs', text: 'Register people with their badge, and choose who may enter each restricted room, with an end date if you like.' },
    { id: 'logs', title: 'Everything is recorded', to: '/access', target: 'access-filters', text: 'Who entered or left, refused badges, and changes to devices, in order of time. Unusual combinations open an investigation for you to review.' },
    { id: 'settings', title: 'Make it yours', to: '/settings', target: 'appearance', text: 'Choose a colour theme, your own accent, light or dark. It follows your account to every device. You can restart this tour here at any time.' }
  ];
  return p.canEdit ? steps : steps.filter(s => !['photos', 'editor', 'connect', 'permissions'].includes(s.id));
}

/** Where a tour stands now, from what was saved. */
export function tourPlace(saved: TourState | undefined, steps: TourStep[]) {
  const done = new Set(saved?.done ?? []), i = steps.findIndex(s => !done.has(s.id));
  return { next: i < 0 ? 0 : i, seen: steps.filter(s => done.has(s.id)).length, finished: saved?.state === 'done' };
}
/** New accounts are greeted by the tour; older ones find it under Help. */
export const isNew = (createdAt: string | undefined, now = Date.now()) => Boolean(createdAt) && now - Date.parse(createdAt!) < 14 * 86400_000;

interface TourCtx { start(from?: number): void; running: boolean; place: ReturnType<typeof tourPlace>; steps: TourStep[] }
const Ctx = createContext<TourCtx | null>(null);
export const useTour = () => useContext(Ctx)!;

export function TourProvider({ children }: { children: ReactNode }) {
  const ws = useWorkspace(), { session } = useAuth(), nav = useNavigate();
  const saved = ws.profile?.preferences?.tour;
  const deviceId = (ws.devices.find(d => ws.sensors.some(s => s.device_id === d.id)) ?? null)?.id ?? null, roomId = ws.rooms[0]?.id ?? null;
  const steps = useMemo(() => tourSteps({ roomId, deviceId, canEdit: ws.canEdit }), [roomId, deviceId, ws.canEdit]);
  const [at, setAt] = useState<number | 'hello' | 'bye' | null>(null);
  const greeted = useRef(false);

  useEffect(() => {
    if (greeted.current || !ws.profile || !ws.ready) return;
    greeted.current = true;
    if (!saved && isNew(session?.user.created_at)) setAt('hello');
  }, [ws.profile, ws.ready, saved, session?.user.created_at]);

  const save = useCallback((state: TourState['state'], done: string[]) => void ws.savePrefs({ tour: { state, done, at: new Date().toISOString() } }), [ws]);
  const done = saved?.done ?? [];
  const show = (i: number) => { nav(steps[i].to); setAt(i); };
  const next = (i: number) => {
    const d = [...new Set([...done, steps[i].id])];
    if (i + 1 >= steps.length) { save('done', d); setAt('bye'); } else { save('active', d); show(i + 1); }
  };
  const stop = () => { if (at !== 'bye' && saved?.state !== 'done') save('skipped', done); setAt(null); };
  const value: TourCtx = { steps, running: at !== null, place: tourPlace(saved, steps), start: from => show(from ?? 0) };
  return (
    <Ctx.Provider value={value}>
      {children}
      {at === 'hello' && <Card title={`Welcome to Echo Chamber`} onClose={stop} foot={<><button className="btn ghost" onClick={stop}>Skip</button><button className="btn primary" data-main onClick={() => { save('active', []); show(0); }}>Show me around</button></>}>
        A short tour of the real screens: rooms, devices, alerts, access. It takes about three minutes, and you can stop and continue whenever you want.</Card>}
      {typeof at === 'number' && steps[at] && <Stop key={steps[at].id} step={steps[at]} i={at} n={steps.length} back={() => show(at - 1)} next={() => next(at)} stop={stop} />}
      {at === 'bye' && <Card title="That was the tour" onClose={() => setAt(null)} foot={<><button className="btn" onClick={() => setAt(null)}>Close</button>
        {ws.canEdit && <button className="btn primary" data-main onClick={() => { setAt(null); nav(ws.rooms.length ? '/devices/setup' : '/infrastructure'); }}>{ws.rooms.length ? 'Add a device' : 'Make your first room'}</button>}</>}>
        The question mark at the top explains the page you are on, and lets you start the tour again.</Card>}
    </Ctx.Provider>
  );
}

function Stop({ step, i, n, back, next, stop }: { step: TourStep; i: number; n: number; back: () => void; next: () => void; stop: () => void }) {
  const loc = useLocation(), mobile = useIsMobile(), [box, setBox] = useState<DOMRect | null>(null), looked = useRef(false);
  const here = loc.pathname === step.to.split('?')[0];
  useEffect(() => {
    if (!here || !step.target) return;
    let frame = 0, last = '', scrolled = false;
    const follow = () => {
      const el = [...document.querySelectorAll<HTMLElement>(`[data-tour="${step.target}"]`)].find(e => e.offsetParent !== null || e.getClientRects().length);
      if (el) {
        looked.current = true;
        if (!scrolled) { scrolled = true; el.scrollIntoView({ block: 'center' }); }
        const r = el.getBoundingClientRect(), s = [r.x, r.y, r.width, r.height].map(Math.round).join();
        if (s !== last) { last = s; setBox(r); }
      } else if (last) { last = ''; setBox(null); }
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => cancelAnimationFrame(frame);
  }, [here, step.target]);
  const pad = 8, vw = innerWidth, vh = innerHeight;
  const hole = box && { left: Math.max(4, box.left - pad), top: Math.max(4, box.top - pad), width: Math.min(vw - 8, box.width + pad * 2), height: Math.min(vh - 8, box.height + pad * 2) };
  // the card goes where the room is: below, above, beside, or at the bottom on a phone
  const W = 360, H = 230, style: React.CSSProperties = {};
  if (hole && !mobile) {
    const x = Math.max(12, Math.min(vw - W - 12, hole.left + hole.width / 2 - W / 2));
    if (vh - hole.top - hole.height > H + 16) Object.assign(style, { left: x, top: hole.top + hole.height + 14 });
    else if (hole.top > H + 16) Object.assign(style, { left: x, bottom: vh - hole.top + 14 });
    else if (vw - hole.left - hole.width > W + 24) Object.assign(style, { left: hole.left + hole.width + 14, top: Math.max(12, Math.min(vh - H, hole.top)) });
    else if (hole.left > W + 24) Object.assign(style, { left: hole.left - W - 14, top: Math.max(12, Math.min(vh - H, hole.top)) });
    else Object.assign(style, { right: 16, bottom: 16 });
  }
  const up = Boolean(mobile && hole && hole.top + hole.height / 2 > vh * 0.55);
  return <>
    <div className={`tour-shade ${hole ? '' : 'full'}`} onClick={e => e.stopPropagation()} />
    {hole && <div className="tour-hole" style={hole} />}
    <Card at={hole && !mobile ? style : undefined} up={up} title={step.title} onClose={stop} count={`${i + 1} of ${n}`} progress={(i + 1) / n}
      foot={<><button className="btn ghost" onClick={stop}>Stop the tour</button><span style={{ flex: 1 }} />{i > 0 && <button className="btn" onClick={back}>Previous</button>}<button className="btn primary" data-main onClick={next}>{i + 1 === n ? 'Finish' : 'Next'}</button></>}>{step.text}</Card>
  </>;
}

function Card({ title, children, foot, onClose, at, up, count, progress }: { title: string; children: ReactNode; foot: ReactNode; onClose: () => void; at?: React.CSSProperties; up?: boolean; count?: string; progress?: number }) {
  const ref = useRef<HTMLDivElement>(null), close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[data-main]')?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current();
      if (e.key !== 'Tab' || !ref.current) return;
      const f = [...ref.current.querySelectorAll<HTMLElement>('button')], a = f.indexOf(document.activeElement as HTMLElement);
      e.preventDefault(); f[(a + (e.shiftKey ? -1 : 1) + f.length) % f.length]?.focus();
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, []);
  return <>
    {count === undefined && <div className="tour-shade full" />}
    <div ref={ref} className={`tour-card ${at ? '' : 'mid'} ${up ? 'up' : ''}`} style={at} role="dialog" aria-modal="true" aria-label={title}>
      {progress !== undefined && <div className="tour-bar"><i style={{ width: `${progress * 100}%` }} /></div>}
      <div className="row between"><h2>{title}</h2>{count && <span className="faint small nowrap">{count}</span>}<button className="btn ghost icon sm" aria-label="Close" onClick={onClose}><Icon name="close" size={15} /></button></div>
      <p>{children}</p>
      <div className="tour-foot">{foot}</div>
    </div>
  </>;
}
