/** Access and security: one timeline out of badge scans, device events and changes, plus investigations. */
import { useCallback, useEffect, useState } from 'react';
import { badgeRecord, partById } from '@echo/shared';
import { api } from './api';
import { ok, sb } from './supabase';
import type { Activity } from './types';
import { useAsync, useAuth, useWorkspace } from './workspace';

export interface Member { id: string; name: string | null; role: string }
export const useMembers = () => { const ws = useWorkspace(); return useAsync(async () => (ws.org ? api<Member[]>(`/api/orgs/${ws.org.id}/members`) : []), [ws.org?.id]); };
export function useActorName() {
  const { session } = useAuth(), m = useMembers();
  return (id: string | null) => (!id ? 'The platform' : id === session?.user.id ? 'You' : m.data?.find(x => x.id === id)?.name ?? 'A member without a name');
}

export type Kind = 'access' | 'refused' | 'door' | 'device' | 'change';
export interface StoredEvent { id: number; device_id: string | null; type: string; message: string | null; data: Record<string, unknown> | null; occurred_at: string }
export interface Item {
  key: string; at: string; kind: Kind; who: string | null; text: string; roomId: string | null; deviceId: string | null;
  method?: string; status?: 'allowed' | 'refused' | 'unknown'; afterHours?: boolean; uid?: string; tone?: 'warning' | 'critical'; icon: string;
}
const DOORS: Record<string, string> = { door_opened: 'Door opened', door_closed: 'Door closed', motion_detected: 'Movement detected' };
const DEVICE: Record<string, string> = { online: 'is online again', offline_timeout: 'stopped answering', disconnected: 'disconnected', mqtt_connected: 'connected', sensor_discovered: 'reported a new sensor', invalid_payload: 'sent a message that was refused' };

export function eventItem(e: StoredEvent, p: { deviceName: (id: string | null) => string; deviceRoom: (id: string | null) => string | null }): Item {
  const base = { key: `e${e.id}`, at: e.occurred_at, deviceId: e.device_id }, b = badgeRecord(e);
  if (b) return { ...base, roomId: b.roomId ?? p.deviceRoom(e.device_id), who: b.person ?? 'Unknown badge', uid: b.uid, method: 'Badge', afterHours: Boolean(e.data?.after_hours),
    kind: b.direction === 'in' || b.direction === 'out' ? 'access' : 'refused', status: b.direction === 'denied' ? 'refused' : b.direction === 'unknown' ? 'unknown' : 'allowed',
    text: b.direction === 'in' ? 'entered' : b.direction === 'out' ? 'left' : b.direction === 'denied' ? 'was refused' : 'was scanned', icon: b.direction === 'in' ? 'enter' : b.direction === 'out' ? 'exit' : 'shield' };
  const roomId = p.deviceRoom(e.device_id), name = p.deviceName(e.device_id);
  if (DOORS[e.type]) return { ...base, roomId, kind: 'door', who: null, text: DOORS[e.type], method: 'Sensor', icon: 'door' };
  if (e.type === 'command_done' || e.type === 'command_failed') {
    const part = partById(String(e.data?.output ?? ''))?.name.toLowerCase() ?? 'output';
    return { ...base, roomId, kind: 'device', who: name, text: e.type === 'command_done' ? `switched its ${part} ${e.data?.on ? 'on' : 'off'}` : `could not switch its ${part}`, tone: e.type === 'command_failed' ? 'warning' : undefined, icon: 'power' };
  }
  return { ...base, roomId, kind: 'device', who: name, text: DEVICE[e.type] ?? `reported: ${e.message || e.type.replace(/_/g, ' ')}`, tone: e.type === 'offline_timeout' ? 'warning' : undefined, icon: 'device' };
}

const ACTIONS: Record<string, string> = {
  device_created: 'added the device', device_updated: 'changed the device', update_devices: 'changed the device', device_deleted: 'deleted the device', delete_devices: 'deleted the device',
  device_secret_rotated: 'replaced the key of the device', device_config_changed: 'changed the board or wiring of', device_program_uploaded: 'uploaded a program to', command_sent: 'sent a command to',
  sensors_added: 'added sensors to', sensor_removed: 'removed a sensor from', firmware_uploaded: 'uploaded firmware', report_generated: 'made a report',
  insert_rooms: 'added the room', update_rooms: 'changed the room', delete_rooms: 'deleted the room', insert_sites: 'added the building', update_sites: 'changed the building', delete_sites: 'deleted the building',
  insert_alert_rules: 'set limits', update_alert_rules: 'changed limits', delete_alert_rules: 'removed limits', room_reslugged: 'changed the identifier of the room',
  incident_acknowledged: 'took on the alert', incident_resolved: 'closed the alert', threshold_suggested: 'asked for a limit suggestion', threshold_suggestion_rejected: 'rejected a limit suggestion'
};
const CASE_STATUS: Record<string, string> = { new: 'new', investigating: 'under investigation', confirmed: 'confirmed', dismissed: 'dismissed', resolved: 'resolved' };
export function activityItem(a: Activity, p: { actor: (id: string | null) => string; deviceName: (id: string | null) => string; deviceRoom: (id: string | null) => string | null }): Item {
  const d = (a.details ?? {}) as Record<string, unknown>, s = (k: string) => (typeof d[k] === 'string' ? d[k] as string : ''), isDevice = /device/.test(a.entity_type ?? '');
  const name = s('name') || s('title') || (isDevice && a.entity_id ? p.deviceName(a.entity_id) : '');
  const text = a.action === 'room_access_granted' ? `gave ${s('person')} permission for ${s('name')}` : a.action === 'room_access_revoked' ? `took away the permission of ${s('person')}`
    : a.action === 'room_access_mode' ? `made ${s('name')} ${d.mode === 'restricted' ? 'restricted' : 'open to all registered badges'}`
    : a.action === 'security_case_status' ? `set the investigation “${s('title')}” to ${CASE_STATUS[s('to')] ?? s('to')}` : a.action === 'security_person_review' ? `reviewed ${s('name')} in an investigation`
    : `${ACTIONS[a.action] ?? a.action.replace(/_/g, ' ')}${name ? ` ${name}` : ''}`;
  return { key: `a${a.id}`, at: a.created_at, kind: 'change', who: p.actor(a.actor_id), text, method: 'App', icon: /secur|access/.test(a.action) ? 'shield' : 'edit',
    roomId: /room/.test(a.entity_type ?? '') ? a.entity_id : isDevice ? p.deviceRoom(a.entity_id) : null, deviceId: isDevice ? a.entity_id : null };
}

/** Joins two newest-first lists. A list that was cut off hides older lines of the other one, so nothing seems missing in between. */
export function joinPages(lists: { items: Item[]; full: boolean }[]) {
  const cuts = lists.filter(l => l.full && l.items.length).map(l => Date.parse(l.items[l.items.length - 1].at)), cut = cuts.length ? Math.max(...cuts) : null;
  const items = lists.flatMap(l => l.items).filter(i => cut === null || Date.parse(i.at) >= cut).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return { items, more: cut === null ? null : new Date(cut).toISOString() };
}

export interface Filter { kind: Kind | ''; roomId: string; who: string; from: string; to: string }
export const NO_FILTER: Filter = { kind: '', roomId: '', who: '', from: '', to: '' };
const TYPES: Partial<Record<Kind, string[]>> = { access: ['badge_in', 'badge_out'], refused: ['badge_denied', 'badge_unknown'], door: Object.keys(DOORS) };
const NOISE = '(mqtt_connected,sensor_discovered,motion_detected)', PAGE = 100;

/** The timeline of the workspace. `who`: "p:<person>" or "a:<account>". Dates are days in local time. */
export function useTimeline(f: Filter) {
  const ws = useWorkspace(), actor = useActorName(), org = ws.org?.id;
  const [raw, setRaw] = useState<{ events: StoredEvent[]; activity: Activity[]; eFull: boolean; aFull: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null), [loading, setLoading] = useState(true), [reloads, setReloads] = useState(0);
  const load = useCallback(async (before: string | null) => {
    if (!org) return { events: [], activity: [], eFull: false, aFull: false };
    const from = f.from ? new Date(`${f.from}T00:00:00`).toISOString() : null, end = f.to ? new Date(new Date(`${f.to}T00:00:00`).getTime() + 86400_000 - 1).toISOString() : null;
    const to = before && end ? (before < end ? before : end) : before ?? end;
    const [w, id] = [f.who.slice(0, 1), f.who.slice(2)], devices = ws.devices.filter(d => d.room_id === f.roomId).map(d => d.id);
    let e = sb().from('device_events').select('id, device_id, type, message, data, occurred_at').eq('org_id', org), a = sb().from('activity_log').select('*').eq('org_id', org);
    if (f.kind && TYPES[f.kind]) e = e.in('type', TYPES[f.kind]!);
    else if (f.kind === 'device') e = e.not('type', 'in', `(${Object.values(TYPES).flat().join(',')})`);
    else e = e.not('type', 'in', NOISE);
    if (w === 'p') e = e.eq('data->>person_id', id);
    if (w === 'a') a = a.eq('actor_id', id);
    if (f.roomId) {
      const list = devices.join(',');
      e = e.or(`data->>room_id.eq.${f.roomId}${list ? `,device_id.in.(${list})` : ''}`);
      a = a.in('entity_id', [f.roomId, ...devices]);
    }
    if (from) { e = e.gte('occurred_at', from); a = a.gte('created_at', from); }
    if (to) { e = e.lte('occurred_at', to); a = a.lte('created_at', to); }
    const noEvents = f.kind === 'change' || w === 'a', noActivity = (f.kind && f.kind !== 'change') || w === 'p';
    const [er, ar] = await Promise.all([noEvents ? [] : e.order('occurred_at', { ascending: false }).limit(PAGE).then(r => ok(r) as StoredEvent[]), noActivity ? [] : a.order('created_at', { ascending: false }).limit(PAGE).then(r => ok(r) as Activity[])]);
    return { events: er, activity: ar, eFull: er.length === PAGE, aFull: ar.length === PAGE };
  }, [org, f.kind, f.roomId, f.who, f.from, f.to, ws.devices.length]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let alive = true;
    setLoading(true);
    load(null).then(r => { if (alive) { setRaw(r); setError(null); } }, e => { if (alive) setError(e instanceof Error ? e.message : String(e)); }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [load, reloads]);
  // a new event of the workspace: start again from the newest line
  const newest = ws.recentEvents[0]?.id;
  useEffect(() => { if (newest === undefined) return; const t = setTimeout(() => setReloads(n => n + 1), 800); return () => clearTimeout(t); }, [newest]);

  const at = { actor, deviceName: (id: string | null) => ws.devices.find(d => d.id === id)?.name ?? 'A deleted device', deviceRoom: (id: string | null) => ws.devices.find(d => d.id === id)?.room_id ?? null };
  const page = joinPages(raw ? [{ items: raw.events.map(e => eventItem(e, at)), full: raw.eFull }, { items: raw.activity.map(a => activityItem(a, at)), full: raw.aFull }] : []);
  const older = async () => {
    if (!raw || !page.more) return;
    setLoading(true);
    try {
      const r = await load(page.more), add = <T extends { id: number }>(a: T[], b: T[]) => [...a, ...b.filter(x => !a.some(y => y.id === x.id))];
      // lines hidden by the cut come again, so each list continues from the cut
      const events = add(raw.events, r.events), activity = add(raw.activity, r.activity);
      setRaw({ events, activity, eFull: r.eFull, aFull: r.aFull });
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setLoading(false); }
  };
  return { items: page.items, more: page.more !== null, older, loading, error, ready: raw !== null, reload: () => setReloads(n => n + 1) };
}

export type CaseStatus = 'new' | 'investigating' | 'confirmed' | 'dismissed' | 'resolved';
export const STATUS_LABEL: Record<CaseStatus, string> = { new: 'New', investigating: 'Under investigation', confirmed: 'Confirmed', dismissed: 'Dismissed', resolved: 'Resolved' };
export interface CasePerson { id: string; case_id: string; subject_type: 'person' | 'account' | 'badge'; subject_id: string; name: string; relevance: 'low' | 'medium' | 'high'; reasons: string[]; review: 'possible' | 'cleared' | 'confirmed'; reviewed_at: string | null }
export interface SecurityCase { id: string; room_id: string | null; device_id: string | null; kind: string; status: CaseStatus; severity: 'warning' | 'critical'; title: string; report: string; evidence: { at: string; source: string; ref: string | null; text: string }[]; occurred_at: string; created_at: string; security_case_people: CasePerson[] }
export interface CaseNote { id: number; actor_id: string | null; action: string; note: string | null; created_at: string }
export interface Grant { id: string; room_id: string; person_id: string; person_name: string; valid_until: string | null; granted_at: string }
/** Same steps as the server allows. */
export const NEXT: Record<CaseStatus, CaseStatus[]> = { new: ['investigating', 'confirmed', 'dismissed', 'resolved'], investigating: ['confirmed', 'dismissed', 'resolved'], confirmed: ['investigating', 'resolved'], dismissed: ['investigating'], resolved: ['investigating'] };

/** The tables come with a database update. Until it is applied: say so, instead of an error. */
export const needsUpdate = (e: { code?: string } | null) => e?.code === '42P01' || e?.code === 'PGRST205' || e?.code === '42703';
export function useCases() {
  const ws = useWorkspace(), q = useAsync(async () => {
    if (!ws.org || !ws.canEdit) return { missing: false, cases: [] as SecurityCase[] };
    const r = await sb().from('security_cases').select('*, security_case_people(*)').eq('org_id', ws.org.id).order('occurred_at', { ascending: false }).limit(200);
    return needsUpdate(r.error) ? { missing: true, cases: [] } : { missing: false, cases: ok(r) as SecurityCase[] };
  }, [ws.org?.id, ws.canEdit]);
  useEffect(() => { const on = () => q.reload(); addEventListener('echo:cases', on); return () => removeEventListener('echo:cases', on); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return q;
}
