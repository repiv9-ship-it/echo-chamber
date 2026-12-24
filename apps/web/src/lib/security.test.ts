import { describe, expect, it, vi } from 'vitest';
vi.mock('./supabase', () => ({ sb: () => ({}), ok: (r: unknown) => r }));
import { tourPlace, tourSteps, isNew } from '../components/Tour';
import { activityItem, eventItem, joinPages, needsUpdate, NEXT, type Item } from './security';
import type { Activity } from './types';

const at = { deviceName: () => 'Door reader', deviceRoom: () => 'room-of-device', actor: () => 'You' };
const ev = (type: string, data: Record<string, unknown> = {}) => eventItem({ id: 1, device_id: 'd', type, message: null, data, occurred_at: '2026-12-23T10:00:00Z' }, at);
const line = (key: string, time: string) => ({ key, at: time } as Item);

describe('timeline', () => {
  it('tells allowed, refused and unknown badges apart', () => {
    expect(ev('badge_in', { uid: '04A1B2C3', person: 'Lina', person_id: 'p', room_id: 'r' })).toMatchObject({ kind: 'access', status: 'allowed', who: 'Lina', text: 'entered', roomId: 'r' });
    expect(ev('badge_denied', { uid: '04A1B2C3', person: 'Lina', person_id: 'p', room_id: 'r' })).toMatchObject({ kind: 'refused', status: 'refused', who: 'Lina', text: 'was refused' });
    expect(ev('badge_unknown', { uid: '04DEAD01' })).toMatchObject({ kind: 'refused', status: 'unknown', who: 'Unknown badge', uid: '04DEAD01' });
  });
  it('uses the room of the device when the event names none', () => expect(ev('door_opened')).toMatchObject({ kind: 'door', roomId: 'room-of-device', who: null }));
  it('describes a permission change', () => {
    const a = { id: 5, actor_id: 'u', action: 'room_access_granted', entity_type: 'room', entity_id: 'r', details: { person: 'Lina', name: 'Lab' }, created_at: '2026-12-23T10:00:00Z' } as unknown as Activity;
    expect(activityItem(a, at)).toMatchObject({ kind: 'change', who: 'You', text: 'gave Lina permission for Lab', roomId: 'r' });
  });
  it('sorts two lists into one', () => {
    const r = joinPages([{ items: [line('a', '2026-01-03T00:00:00Z'), line('b', '2026-01-01T00:00:00Z')], full: false }, { items: [line('c', '2026-01-02T00:00:00Z')], full: false }]);
    expect(r.items.map(i => i.key)).toEqual(['a', 'c', 'b']); expect(r.more).toBeNull();
  });
  it('holds back lines older than the end of a list that was cut off', () => {
    const r = joinPages([{ items: [line('a', '2026-01-05T00:00:00Z'), line('b', '2026-01-04T00:00:00Z')], full: true }, { items: [line('c', '2026-01-02T00:00:00Z')], full: false }]);
    expect(r.items.map(i => i.key)).toEqual(['a', 'b']); expect(r.more).toBe('2026-01-04T00:00:00.000Z');
  });
});

describe('investigations', () => {
  it('can always be opened again, and never go back to new', () => {
    for (const to of Object.values(NEXT)) { expect(to).not.toContain('new'); expect(to.length).toBeGreaterThan(0); }
    for (const s of ['confirmed', 'dismissed', 'resolved'] as const) expect(NEXT[s]).toContain('investigating');
  });
  it('recognises a database without the update', () => { expect(needsUpdate({ code: 'PGRST205' })).toBe(true); expect(needsUpdate({ code: '42501' })).toBe(false); expect(needsUpdate(null)).toBe(false); });
});

describe('guided tour', () => {
  const all = tourSteps({ roomId: 'r', deviceId: 'd', canEdit: true });
  it('covers the twelve subjects, viewers see only what they can use', () => {
    expect(all).toHaveLength(12); expect(new Set(all.map(s => s.id)).size).toBe(12);
    expect(tourSteps({ roomId: 'r', deviceId: 'd', canEdit: false }).length).toBeLessThan(12);
  });
  it('never points to a page of something that does not exist', () => { for (const s of tourSteps({ roomId: null, deviceId: null, canEdit: true })) expect(s.to).not.toMatch(/null|undefined/); });
  it('continues at the first stop not seen', () => {
    expect(tourPlace({ state: 'skipped', done: ['dashboard', 'rooms'], at: '' }, all)).toEqual({ next: 2, seen: 2, finished: false });
    expect(tourPlace(undefined, all).next).toBe(0);
  });
  it('greets only recent accounts', () => { const now = Date.parse('2026-12-23'); expect(isNew('2026-12-20', now)).toBe(true); expect(isNew('2026-01-01', now)).toBe(false); expect(isNew(undefined, now)).toBe(false); });
});
