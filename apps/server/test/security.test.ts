import { beforeEach, describe, expect, it } from 'vitest';
import { AccessControl } from '../src/access.ts';
import { correlate, SecurityMonitor, type Activity, type CasePerson, type NewCase, type SecurityStore, type StoredEvent } from '../src/security.ts';
import { cleanError, settingsPartition } from '../src/compiler.ts';
import { silentLog } from './fake-store.ts';

const T = Date.parse('2026-12-14T10:00:00Z'), iso = (min: number) => new Date(T + min * 60_000).toISOString();
const dev = (id: string, roomId: string | null = 'room1') => ({ id, orgId: 'org1', roomId, name: `Node ${id}` }) as never;
const badge = (type: string, min: number, person: string | null, extra = {}): StoredEvent => ({ id: 1, device_id: 'd1', type, severity: 'info', message: `${person ?? 'Unknown'} ${type}`, occurred_at: iso(min),
  data: { uid: person ? 'AA11BB22' : 'DEADBEEF', person, person_id: person ? `p-${person}` : null, room_id: 'room1', ...extra } });
const change = (action: string, min: number, entity: string, actor: string | null = 'u1'): Activity => ({ id: 9, actor_id: actor, action, entity_type: 'device', entity_id: entity, details: {}, created_at: iso(min) });

class Fake implements SecurityStore {
  ev: StoredEvent[] = []; act: Activity[] = []; cases: (NewCase & { id: string; status: string; people: CasePerson[] })[] = []; notes: string[] = [];
  async events() { return this.ev; }
  async activity() { return this.act; }
  async names() { return new Map([['u1', 'Ahmed']]); }
  async openCase(_o: string, kinds: string[], a: { deviceId?: string; roomId?: string; subjectId?: string }) {
    return this.cases.find(c => kinds.includes(c.kind) && ['new', 'investigating'].includes(c.status) && (!a.deviceId || c.device_id === a.deviceId) && (!a.roomId || c.room_id === a.roomId) && (!a.subjectId || c.people.some(p => p.subject_id === a.subjectId)))?.id ?? null;
  }
  async create(c: NewCase, people: CasePerson[]) { const id = String(this.cases.length + 1); this.cases.push({ ...c, id, status: 'new', people }); return id; }
  async note(_o: string, _c: string, _a: string, n: string) { this.notes.push(n); }
}

describe('incident detection', () => {
  let store: Fake, clock: number, m: SecurityMonitor, down: boolean;
  beforeEach(() => { store = new Fake(); clock = T - 60 * 60_000; down = false; m = new SecurityMonitor(store, silentLog, { presenceAt: async () => ({ inside: [], lastEntry: null, lastScan: null }) }, () => down, () => clock); clock = T + 2 * 60_000; });

  it('opens a case with evidence when a device stops after someone entered, without naming a culprit', async () => {
    store.ev = [badge('badge_in', -3, 'Sara')];
    await m.deviceLost(dev('d1'), T);
    expect(store.cases).toHaveLength(1);
    const c = store.cases[0];
    expect(c).toMatchObject({ kind: 'failure_after_access', device_id: 'd1', status: 'new', severity: 'warning' });
    expect(c.people).toEqual([expect.objectContaining({ subject_type: 'person', subject_id: 'p-Sara', relevance: 'medium', reasons: ['Entered the room 3 minutes before the last message'] })]);
    expect(c.evidence.map(e => e.at)).toEqual([iso(-3), iso(0)]);
    expect(c.report).toMatch(/does not show that anyone caused it/); expect(c.report).toMatch(/power or USB cable/);
    expect(`${c.title}${c.report}`).not.toMatch(/responsible|guilty|culprit/i);
  });
  it('treats a device that just goes silent as an ordinary outage', async () => {
    await m.deviceLost(dev('d1'), T);
    store.ev = [badge('badge_in', -40, 'Sara')]; store.act = [change('update_devices', -5, 'another-device'), change('device_config_changed', -120, 'd1'), change('device_config_changed', -5, 'd1', null)];
    await m.deviceLost(dev('d1'), T);
    expect(store.cases).toEqual([]);
  });
  it('links a configuration change to the account that made it', async () => {
    store.act = [change('device_config_changed', -4, 'd1')];
    await m.deviceLost(dev('d1'), T);
    expect(store.cases[0]).toMatchObject({ kind: 'config_before_failure', people: [{ subject_type: 'account', subject_id: 'u1', name: 'Ahmed', relevance: 'high' }] });
  });
  it('adds to the open case instead of opening another, and opens a new one once it is closed', async () => {
    store.ev = [badge('badge_in', -3, 'Sara')];
    await m.deviceLost(dev('d1'), T); await m.deviceLost(dev('d1'), T + 60_000);
    expect(store.cases).toHaveLength(1); expect(store.notes[0]).toMatch(/again/);
    store.cases[0].status = 'dismissed';
    await m.deviceLost(dev('d1'), T + 120_000);
    expect(store.cases).toHaveLength(2);
  });
  it('sees several devices of a room lost together as one thing', async () => {
    await Promise.all([m.deviceLost(dev('d1'), T), m.deviceLost(dev('d2'), T + 20_000), m.deviceLost(dev('d3'), T + 40_000), m.deviceLost(dev('x', 'room2'), T)]);
    expect(store.cases.map(c => c.kind)).toEqual(['multiple_devices_lost']);
    expect(store.cases[0].report).toMatch(/power, Wi-Fi or internet/); expect(store.notes).toHaveLength(1);
  });
  it('does not blame devices when the platform itself was away', async () => {
    store.ev = [badge('badge_in', -3, 'Sara')];
    await m.deviceLost(dev('d1'), T - 2 * 60 * 60_000);  // last heard before this server started
    down = true; await m.deviceLost(dev('d1'), T);
    expect(store.cases).toEqual([]);
  });
  it('reports a badge without permission, and three unknown badges in ten minutes', async () => {
    const e = (type: string, min: number, person: string | null) => ({ ...badge(type, min, person), org_id: 'org1' }) as never;
    await m.badge(dev('d1'), e('badge_in', 0, 'Sara')); expect(store.cases).toEqual([]);
    await m.badge(dev('d1'), e('badge_denied', 0, 'Sara')); await m.badge(dev('d1'), e('badge_denied', 1, 'Sara')); await m.badge(dev('d1'), e('badge_denied', 1, 'Omar'));
    expect(store.cases.map(c => c.kind)).toEqual(['unauthorized_access', 'unauthorized_access']); expect(store.notes).toHaveLength(1);
    await m.badge(dev('d1'), e('badge_unknown', 0, null)); await m.badge(dev('d1'), e('badge_unknown', 1, null)); await m.badge(dev('d1'), e('badge_unknown', 20, null));
    expect(store.cases).toHaveLength(2);
    await m.badge(dev('d1'), e('badge_unknown', 21, null)); await m.badge(dev('d1'), e('badge_unknown', 22, null));
    expect(store.cases[2]).toMatchObject({ kind: 'unknown_badges', people: [{ subject_type: 'badge', subject_id: 'DEADBEEF' }] });
  });
  it('keeps working when a table is missing or the database fails', async () => {
    store.ev = [badge('badge_in', -3, 'Sara')];
    const create = store.create.bind(store);
    store.create = async () => { throw Object.assign(new Error('no table'), { code: 'PGRST205' }); };
    await m.deviceLost(dev('d1'), T); store.create = create; await m.deviceLost(dev('d1'), T);
    expect(store.cases).toHaveLength(1);
  });
  it('people inside at the time are listed, someone from another room is not', () => {
    const inside = [{ uid: 'C0FFEE11', person: 'Omar', personId: 'p-Omar', roomId: 'room1', direction: 'in' as const, at: iso(-200) }];
    const r = correlate({ device: { id: 'd1', name: 'N', roomId: 'room1' }, lastSeen: T, events: [badge('badge_out', -2, 'Sara'), badge('badge_in', -2, 'Eve', { room_id: 'room2' })], activity: [], inside, names: new Map() })!;
    expect(r.people.map(p => p.name).sort()).toEqual(['Omar', 'Sara']);
  });
});

describe('room permissions', () => {
  const people = [{ id: 'p1', name: 'Sara', uid: 'AA11BB22' }, { id: 'p2', name: 'Omar', uid: 'CC33DD44' }];
  const at = (m: number) => new Date(T + m * 60_000);
  it('lets in only people with a valid permission, and always lets people leave', async () => {
    let grants: { personId: string; validUntil: string | null }[] | null = [{ personId: 'p1', validUntil: iso(30) }];
    const ac = new AccessControl({ people: async () => people, roomBadges: async () => [], roomGrants: async () => grants }, () => T);
    expect((await ac.onScan(dev('d1'), 'AA11BB22', at(0)))?.event.type).toBe('badge_in');
    const no = await ac.onScan(dev('d1'), 'CC33DD44', at(1));
    expect(no?.event).toMatchObject({ type: 'badge_denied', severity: 'warning' });
    expect((await ac.presence('org1', 'room1'))?.inside.map(p => p.person)).toEqual(['Sara']);
    grants = []; ac.invalidateGrants('room1');
    expect((await ac.onScan(dev('d1'), 'AA11BB22', at(2)))?.event.type).toBe('badge_out');
    expect((await ac.onScan(dev('d1'), 'AA11BB22', at(3)))?.event.type).toBe('badge_denied');
    grants = [{ personId: 'p1', validUntil: iso(30) }]; ac.invalidateGrants('room1');
    expect((await ac.onScan(dev('d1'), 'AA11BB22', at(31)))?.event.type).toBe('badge_denied');       // ended
    grants = null; ac.invalidateGrants('room1');
    expect((await ac.onScan(dev('d1'), 'CC33DD44', at(32)))?.event.type).toBe('badge_in');            // open room
  });
  it('says so when the permission could not be checked', async () => {
    const ac = new AccessControl({ people: async () => people, roomBadges: async () => [], roomGrants: async () => { throw new Error('db'); } }, () => T);
    expect((await ac.onScan(dev('d1'), 'AA11BB22', at(0)))?.event.data).toMatchObject({ permission_unchecked: true });
  });
});

describe('compiler helpers', () => {
  it('finds the settings area in a partition table', () => {
    const t = new Uint8Array(96).fill(0xff), v = new DataView(t.buffer);
    [[0, 2, 0x9000], [0, 0x10, 0x10000], [1, 0x82, 0x290000]].forEach(([type, sub, off], i) => { v.setUint16(i * 32, 0x50aa, true); t[i * 32 + 2] = type; t[i * 32 + 3] = sub; v.setUint32(i * 32 + 4, off, true); });
    expect(settingsPartition(t)).toBe(0x290000); expect(settingsPartition(new Uint8Array(64))).toBeNull();
  });
  it('shows compiler errors without the folders of the server', () => {
    const e = cleanError('Compiling...\nC:\\Users\\someone\\x\\echo-universal.ino:12:3: error: bad\n/home/me/a/b.h:1: error: worse');
    expect(e).toBe('echo-universal.ino:12:3: error: bad\nb.h:1: error: worse');
  });
});
