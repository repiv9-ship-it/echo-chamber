import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { ok, sb } from './supabase';
import type { Device, DeviceEvent, Incident, Membership, Org, Prefs, Profile, Role, Room, Sensor, Site, Telemetry } from './types';
import { toast } from '../components/ui';

// ------------------------------------------------------------------ auth
interface AuthState { session: Session | null; loading: boolean; recovering: boolean }
const AuthCtx = createContext<AuthState>({ session: null, loading: true, recovering: false });
export const useAuth = () => useContext(AuthCtx);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ session: null, loading: true, recovering: false });
  useEffect(() => {
    sb().auth.getSession().then(({ data }) => setState(s => ({ ...s, session: data.session, loading: false })));
    const { data } = sb().auth.onAuthStateChange((event, session) => {
      setState(s => ({ session, loading: false, recovering: event === 'PASSWORD_RECOVERY' ? true : event === 'SIGNED_OUT' ? false : s.recovering }));
    });
    return () => data.subscription.unsubscribe();
  }, []);
  return <AuthCtx.Provider value={state}>{children}</AuthCtx.Provider>;
}
export const clearRecovery = () => window.location.replace('/');

// ------------------------------------------------------------------ workspace
type Listener = (t: Telemetry) => void;
interface WorkspaceState {
  ready: boolean;
  error: string | null;
  profile: Profile | null;
  memberships: Membership[];
  org: Org | null;
  role: Role | null;
  canEdit: boolean;
  sites: Site[];
  rooms: Room[];
  devices: Device[];
  sensors: Sensor[];
  incidents: Incident[]; // unresolved
  recentEvents: DeviceEvent[];
  live: boolean;
  switchOrg(id: string): void;
  reload(what?: ('sites' | 'rooms' | 'devices' | 'sensors' | 'incidents' | 'orgs' | 'profile')[]): Promise<void>;
  onTelemetry(fn: Listener): () => void;
  patchDevice(d: Partial<Device> & { id: string }): void;
  /** Changes some preferences of the account and keeps the others, also those another device saved meanwhile. */
  savePrefs(patch: Partial<Prefs>): Promise<void>;
  /** Security cases nobody has finished (owners and admins only). */
  openCases: number;
}
const WsCtx = createContext<WorkspaceState | null>(null);
export function useWorkspace(): WorkspaceState {
  const v = useContext(WsCtx);
  if (!v) throw new Error('useWorkspace outside provider');
  return v;
}

const ORG_KEY = 'echo.currentOrg';

export function WorkspaceProvider({ session, children }: { session: Session; children: ReactNode }) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [orgId, setOrgId] = useState<string | null>(null);
  const [sites, setSites] = useState<Site[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [sensors, setSensors] = useState<Sensor[]>([]);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [recentEvents, setEvents] = useState<DeviceEvent[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const [openCases, setOpenCases] = useState(0);
  const prefsQueue = useRef<Promise<void>>(Promise.resolve());
  const listeners = useRef(new Set<Listener>());
  const profileRef = useRef<Profile | null>(null);
  profileRef.current = profile;

  const loadOrgs = useCallback(async () => {
    const [p, m] = await Promise.all([
      sb().from('profiles').select('*').eq('id', session.user.id).maybeSingle(),
      sb().from('organization_members').select('org_id, user_id, role, organizations(*)').eq('user_id', session.user.id)
    ]);
    const prof = ok(p) as Profile | null;
    const mem = (ok(m) ?? []) as unknown as Membership[];
    setProfile(prof);
    setMemberships(mem);
    const stored = localStorage.getItem(ORG_KEY);
    const pick = mem.find(x => x.org_id === stored)?.org_id ?? mem.find(x => x.org_id === prof?.default_org_id)?.org_id ?? mem[0]?.org_id ?? null;
    setOrgId(cur => (cur && mem.some(x => x.org_id === cur) ? cur : pick));
    return mem;
  }, [session.user.id]);

  const savePrefs = useCallback((patch: Partial<Prefs>) => {
    setProfile(p => p && { ...p, preferences: { ...p.preferences, ...patch } });   // shown at once
    const job = prefsQueue.current.then(async () => {
      const row = ok(await sb().from('profiles').select('preferences').eq('id', session.user.id).single()) as { preferences: Prefs | null };
      ok(await sb().from('profiles').update({ preferences: { ...(row.preferences ?? {}), ...patch } }).eq('id', session.user.id).select('id').single());
    });
    prefsQueue.current = job.catch(() => {});
    return job.catch(e => { toast(`Your setting could not be saved: ${e instanceof Error ? e.message : e}`, 'error'); });
  }, [session.user.id]);

  const loaders = useMemo(() => ({
    sites: async (o: string) => setSites(ok(await sb().from('sites').select('*').eq('org_id', o).order('name')) ?? []),
    rooms: async (o: string) => setRooms(ok(await sb().from('rooms').select('*').eq('org_id', o).order('name')) ?? []),
    devices: async (o: string) => setDevices(ok(await sb().from('devices').select('*').eq('org_id', o).order('name')) ?? []),
    sensors: async (o: string) => setSensors(ok(await sb().from('sensors').select('*').eq('org_id', o)) ?? []),
    incidents: async (o: string) => setIncidents(ok(await sb().from('incidents').select('*').eq('org_id', o).neq('status', 'resolved').is('condition_cleared_at', null).order('opened_at', { ascending: false })) ?? []),
    events: async (o: string) => setEvents(ok(await sb().from('device_events').select('*').eq('org_id', o).order('occurred_at', { ascending: false }).limit(50)) ?? [])
  }), []);

  useEffect(() => {
    loadOrgs().catch(e => setError(e.message)).finally(() => { if (!orgId) setReady(true); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadOrgs]);

  // Load the selected workspace and subscribe to live changes (RLS filters what Realtime delivers).
  useEffect(() => {
    if (!orgId) return;
    let cancelled = false;
    setReady(false);
    localStorage.setItem(ORG_KEY, orgId);
    Promise.all(Object.values(loaders).map(fn => fn(orgId)))
      .then(() => !cancelled && (setError(null), setReady(true)))
      .catch(e => !cancelled && (setError(e.message), setReady(true)));

    const upsert = <T extends { id: string | number }>(set: (fn: (prev: T[]) => T[]) => void, row: T) =>
      set(prev => { const i = prev.findIndex(x => x.id === row.id); if (i < 0) return [...prev, row]; const n = prev.slice(); n[i] = { ...n[i], ...row }; return n; });
    const remove = <T extends { id: string | number }>(set: (fn: (prev: T[]) => T[]) => void, id: string | number) => set(prev => prev.filter(x => x.id !== id));

    const ch = sb().channel(`org:${orgId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'devices', filter: `org_id=eq.${orgId}` }, p => {
        if (p.eventType === 'DELETE') remove(setDevices, (p.old as Device).id); else upsert(setDevices, p.new as Device);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sensors', filter: `org_id=eq.${orgId}` }, p => {
        if (p.eventType === 'DELETE') remove(setSensors, (p.old as Sensor).id); else upsert(setSensors, p.new as Sensor);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'incidents', filter: `org_id=eq.${orgId}` }, p => {
        const row = p.new as Incident;
        if (p.eventType === 'DELETE' || row.status === 'resolved' || row.condition_cleared_at) remove(setIncidents, (p.old as Incident).id ?? row.id);
        else upsert(setIncidents, row);
        if (p.eventType === 'INSERT' || (p.eventType === 'UPDATE' && (p.old as Incident)?.severity !== row.severity && row.severity === 'critical')) notifyIncident(row, profileRef.current);
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'device_events', filter: `org_id=eq.${orgId}` }, p => {
        setEvents(prev => [p.new as DeviceEvent, ...prev].slice(0, 50));
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'telemetry', filter: `org_id=eq.${orgId}` }, p => {
        for (const fn of listeners.current) fn(p.new as Telemetry);
      })
      .subscribe(status => setLive(status === 'SUBSCRIBED'));

    return () => { cancelled = true; void sb().removeChannel(ch); };
  }, [orgId, loaders]);

  const membership = memberships.find(m => m.org_id === orgId) ?? null;
  const canEdit = membership?.role === 'owner' || membership?.role === 'admin';
  useEffect(() => {
    if (!orgId || !canEdit) { setOpenCases(0); return; }
    let alive = true;
    const count = () => void sb().from('security_cases').select('id').eq('org_id', orgId).in('status', ['new', 'investigating']).limit(100).then(r => { if (alive) setOpenCases(r.error ? 0 : r.data.length); });
    count();
    const ch = sb().channel(`cases:${orgId}`).on('postgres_changes', { event: '*', schema: 'public', table: 'security_cases', filter: `org_id=eq.${orgId}` }, () => { count(); window.dispatchEvent(new Event('echo:cases')); }).subscribe();
    return () => { alive = false; void sb().removeChannel(ch); };
  }, [orgId, canEdit]);
  const value: WorkspaceState = {
    ready, error, profile, memberships, org: membership?.organizations ?? null, role: membership?.role ?? null,
    canEdit, savePrefs, openCases,
    sites, rooms, devices, sensors, incidents, recentEvents, live,
    switchOrg: id => setOrgId(id),
    reload: async (what = ['sites', 'rooms', 'devices', 'sensors', 'incidents']) => {
      if (what.includes('orgs') || what.includes('profile')) await loadOrgs();
      if (!orgId) return;
      await Promise.all(what.filter(w => w in loaders).map(w => loaders[w as keyof typeof loaders](orgId)));
    },
    onTelemetry: fn => { listeners.current.add(fn); return () => listeners.current.delete(fn); },
    patchDevice: d => setDevices(prev => prev.map(x => (x.id === d.id ? { ...x, ...d } : x)))
  };
  return <WsCtx.Provider value={value}>{children}</WsCtx.Provider>;
}

/** Incident id → "severity|occurrences" already announced: Realtime updates often lack the old row, so de-duplicate here. */
const announced = new Map<string, string>();

function notifyIncident(inc: Incident, profile: Profile | null) {
  const stamp = `${inc.severity}|${inc.occurrences}`;
  if (announced.get(inc.id) === stamp) return;
  announced.set(inc.id, stamp);
  const prefs = profile?.preferences ?? {};
  const wanted = inc.severity === 'critical' ? prefs.notifyCritical !== false : prefs.notifyWarning === true;
  if (!wanted) return;
  if (inc.severity === 'critical') window.dispatchEvent(new CustomEvent('echo:critical', { detail: inc })); // alert card
  else toast(`Warning: ${inc.title}`, 'info');
  if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
    new Notification(`Echo Chamber: ${inc.severity}`, { body: inc.title, tag: inc.id });
  }
}

export function useNow(intervalMs = 10_000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), intervalMs); return () => clearInterval(t); }, [intervalMs]);
  return now;
}

/** Small async loader with loading/error state and manual reload. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): { data: T | undefined; error: string | null; loading: boolean; reload: () => void; setData: (v: T) => void } {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    fn().then(d => { if (alive) { setData(d); setError(null); } }).catch(e => alive && setError(e.message ?? String(e))).finally(() => alive && setLoading(false));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, n]);
  return { data, error, loading, reload: () => setN(x => x + 1), setData };
}
