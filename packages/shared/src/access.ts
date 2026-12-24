/**
 * Badge (NFC / RFID) entry log. A reader in a room publishes `badge_scan` events with the card UID; the server maps the
 * UID to a person registered in the workspace and records `badge_in` / `badge_out`. Each scan toggles the person's
 * presence in that room (scan when entering, scan again when leaving).
 */

export interface Person { id: string; name: string; uid: string; role?: string }

export const BADGE_EVENT_TYPES = ['badge_in', 'badge_out', 'badge_unknown', 'badge_denied'] as const;
/** denied: a registered person without permission for a restricted room. They are not counted as inside. */
export type BadgeDirection = 'in' | 'out' | 'unknown' | 'denied';

export interface BadgeRecord {
  uid: string; person: string | null; personId: string | null; roomId: string | null; direction: BadgeDirection; at: string;
}

/** Card UIDs are hex bytes; readers print them as "04:A1:B2:C3", "04 a1 b2 c3" or "04A1B2C3". */
export function normalizeUid(raw: unknown): string | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const s = String(raw).toUpperCase().replace(/[\s:\-.]/g, '');
  return /^[0-9A-F]{4,32}$/.test(s) ? s : null;
}

/** People stored in the workspace settings (`organizations.settings.people`), validated; bad entries are dropped. */
export function parsePeople(v: unknown): Person[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: Person[] = [];
  for (const p of v) {
    if (!p || typeof p !== 'object') continue;
    const o = p as Record<string, unknown>;
    const uid = normalizeUid(o.uid);
    const name = typeof o.name === 'string' ? o.name.trim().slice(0, 80) : '';
    if (!uid || !name || seen.has(uid)) continue;
    seen.add(uid);
    out.push({ id: typeof o.id === 'string' && o.id ? o.id.slice(0, 64) : uid, name, uid, ...(typeof o.role === 'string' && o.role.trim() ? { role: o.role.trim().slice(0, 60) } : {}) });
  }
  return out;
}

/** A stored device event as a badge record, or null when it is not a badge event. */
export function badgeRecord(ev: { type: string; data?: Record<string, unknown> | null; occurred_at: string }): BadgeRecord | null {
  if (!(BADGE_EVENT_TYPES as readonly string[]).includes(ev.type)) return null;
  const d = ev.data ?? {};
  const uid = normalizeUid(d.uid);
  if (!uid) return null;
  return {
    uid,
    person: typeof d.person === 'string' ? d.person : null,
    personId: typeof d.person_id === 'string' ? d.person_id : null,
    roomId: typeof d.room_id === 'string' ? d.room_id : null,
    direction: ev.type === 'badge_in' ? 'in' : ev.type === 'badge_out' ? 'out' : ev.type === 'badge_denied' ? 'denied' : 'unknown',
    at: ev.occurred_at
  };
}

const byTime = (a: BadgeRecord, b: BadgeRecord) => Date.parse(a.at) - Date.parse(b.at);

/** Who is inside `roomId` at `at` (default: now), from known-person entries and exits, plus the last person who entered. */
export function presenceAt(records: BadgeRecord[], roomId: string, at: Date | string = new Date()) {
  const t = typeof at === 'string' ? Date.parse(at) : at.getTime();
  const inRoom = records.filter(r => r.roomId === roomId && Date.parse(r.at) <= t).sort(byTime);
  const state = new Map<string, BadgeRecord>();
  let lastEntry: BadgeRecord | null = null;
  for (const r of inRoom) {
    if (r.direction === 'in') { state.set(r.uid, r); lastEntry = r; }
    else if (r.direction === 'out') state.delete(r.uid);
  }
  const inside = [...state.values()].sort((a, b) => byTime(b, a));
  const lastScan = inRoom.length ? inRoom[inRoom.length - 1] : null;
  return { inside, lastEntry, lastScan };
}

/**
 * The last known person near something that happened in a room at `at`: someone still inside at that moment, otherwise
 * the last person who entered before it. Null when nobody badged in. Being near is a lead to check, not proof.
 */
export function responsibleAt(records: BadgeRecord[], roomId: string, at: Date | string) {
  const { inside, lastEntry } = presenceAt(records, roomId, at);
  return { person: inside[0] ?? lastEntry, stillInside: inside.length > 0, inside };
}
