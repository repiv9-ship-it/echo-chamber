import { useEffect, useMemo, useRef } from 'react';
import { BADGE_EVENT_TYPES, badgeRecord, parsePeople, type BadgeRecord, type Person } from '@echo/shared';
import { ok, sb } from './supabase';
import { useAsync, useWorkspace } from './workspace';

export interface BadgeEntry extends BadgeRecord { id: number; deviceId: string | null; message: string | null; afterHours: boolean }

/** Badge events of the current workspace (RLS-scoped), newest first; reloads when a new one arrives over Realtime. */
export function useBadgeLog(opts: { roomId?: string | null; sinceMs?: number; limit?: number } = {}) {
  const ws = useWorkspace();
  const orgId = ws.org?.id;
  const sinceMs = opts.sinceMs ?? 7 * 24 * 3600_000;
  const q = useAsync(async () => {
    if (!orgId) return [] as BadgeEntry[];
    let query = sb().from('device_events').select('id, device_id, type, message, data, occurred_at').eq('org_id', orgId)
      .in('type', [...BADGE_EVENT_TYPES]).gte('occurred_at', new Date(Date.now() - sinceMs).toISOString())
      .order('occurred_at', { ascending: false }).limit(opts.limit ?? 500);
    if (opts.roomId) query = query.eq('data->>room_id', opts.roomId);
    const rows = ok(await query) ?? [];
    return rows.flatMap(r => {
      const b = badgeRecord(r);
      return b ? [{ ...b, id: r.id as number, deviceId: r.device_id as string | null, message: r.message as string | null, afterHours: Boolean((r.data as Record<string, unknown> | null)?.after_hours) }] : [];
    });
  }, [orgId, opts.roomId, sinceMs]);

  // Realtime: the workspace already streams device_events; reload when a badge event shows up.
  const newest = ws.recentEvents.find(e => (BADGE_EVENT_TYPES as readonly string[]).includes(e.type))?.id;
  const seen = useRef(newest);
  useEffect(() => {
    if (newest !== undefined && newest !== seen.current) { seen.current = newest; q.reload(); }
  }, [newest]); // eslint-disable-line react-hooks/exhaustive-deps
  return q;
}

/** People registered in the workspace (organizations.settings.people). */
export function usePeople(): Person[] {
  const ws = useWorkspace();
  return useMemo(() => parsePeople(ws.org?.settings?.people), [ws.org?.settings]);
}

export function fmtTime(iso: string) {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}
