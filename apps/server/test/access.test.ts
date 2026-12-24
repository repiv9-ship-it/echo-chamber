import { describe, expect, it } from 'vitest';
import { AccessControl, type AccessStore } from '../src/access.ts';

const device = { id: 'dev1', orgId: 'org1', roomId: 'room1', name: 'Door Node' } as never;
const store: AccessStore = {
  async people() { return [{ id: 'p1', name: 'Sara', uid: 'AA11BB22' }]; },
  async roomBadges() { return []; },
  async roomSchedule() { return { enabled: true, tz: 'UTC', days: [1, 2, 3, 4, 5], start: '08:00', end: '18:00', severity: 'critical' }; }
};

describe('badge scans and access hours', () => {
  it('flags an entry outside access hours and keeps the room alert until the person leaves', async () => {
    const ac = new AccessControl(store, () => Date.parse('2026-12-13T22:00:00Z'));
    const sunday = new Date('2026-12-13T22:00:00Z');
    const a = await ac.onScan(device, 'AA:11:BB:22', sunday);
    expect(a?.event.type).toBe('badge_in');
    expect(a?.event.severity).toBe('warning');
    expect(a?.event.data?.after_hours).toBe(true);
    expect(a?.alert).toMatchObject({ severity: 'critical' });
    expect((a?.alert as { detail: string }).detail).toContain('Sara');
    const b = await ac.onScan(device, 'AA11BB22', new Date('2026-12-13T22:05:00Z'));
    expect(b?.event.type).toBe('badge_out');
    expect(b?.alert).toBe('clear');
  });
  it('does not flag entries within access hours', async () => {
    const ac = new AccessControl(store, () => Date.parse('2026-12-14T10:00:00Z'));
    const a = await ac.onScan(device, 'AA11BB22', new Date('2026-12-14T10:00:00Z'));
    expect(a?.event.severity).toBe('info');
    expect(a?.event.data?.after_hours).toBeUndefined();
    expect(a?.alert).toBe('clear');
  });
});
