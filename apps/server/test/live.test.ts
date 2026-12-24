/** Two servers on one database: only one records at a time, and the online one only while a window is open. */
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LEASE_MS, Live, type LeaseStore } from '../src/live.ts';
import { silentLog } from './fake-store.ts';

class FakeLease implements LeaseStore {
  holder: string | null = null; expires = 0; down = false;
  async take(h: string, until: number, now: number) {
    if (this.down) throw new Error('database unreachable');
    const mine = this.holder === h, free = this.expires;
    if (!mine && this.expires >= now) return null;
    this.holder = h; this.expires = until;
    return { freeSince: mine ? now : free };
  }
  async release(h: string, now: number) { if (this.holder === h) { this.holder = null; this.expires = now; } }
}
const job = () => { const j = { on: false, away: -1, starts: 0, async takeOver(ms: number) { j.on = true; j.away = ms; j.starts++; }, async standDown() { j.on = false; } }; return j; };

afterEach(() => { vi.useRealTimers(); });

describe('message lease', () => {
  it('lets one server record, and hands over at once when it stops', async () => {
    vi.useFakeTimers();
    const lease = new FakeLease(), a = job(), b = job(), la = new Live(lease, a, silentLog), lb = new Live(lease, b, silentLog);
    await la.start(); await lb.start();
    expect([a.on, b.on]).toEqual([true, false]);
    await vi.advanceTimersByTimeAsync(3 * LEASE_MS);
    expect([a.on, b.on, a.starts]).toEqual([true, false, 1]);
    await la.stop();
    expect(a.on).toBe(false);
    await vi.advanceTimersByTimeAsync(2500);
    expect(b.on).toBe(true);
    expect(b.away).toBeLessThan(2500);
    await lb.stop();
  });

  it('takes over from a server that died, and says how long nobody recorded', async () => {
    vi.useFakeTimers();
    const lease = new FakeLease(); lease.holder = 'dead'; lease.expires = Date.now() - 90_000;
    const a = job(), la = new Live(lease, a, silentLog);
    await la.start();
    expect(a.on).toBe(true); expect(a.away).toBe(90_000);
    await la.stop();
  });

  it('stops recording when it can no longer prove it holds the lease', async () => {
    vi.useFakeTimers();
    const lease = new FakeLease(), a = job(), la = new Live(lease, a, silentLog);
    await la.start(); lease.down = true;
    await vi.advanceTimersByTimeAsync(LEASE_MS - 6000);
    expect(a.on).toBe(true); // a short database problem is not a reason to stop
    await vi.advanceTimersByTimeAsync(12_000);
    expect(a.on).toBe(false);
    lease.down = false;
    await vi.advanceTimersByTimeAsync(3000);
    expect(a.on).toBe(true);
    await la.stop();
  });
});

describe('GET /api/live', () => {
  it('needs a signed-in user, and listens exactly while a window is open', async () => {
    vi.doMock('../src/auth.ts', async orig => ({ ...await orig<typeof import('../src/auth.ts')>(), requireUser: async (r: { headers: Record<string, string> }) => {
      if (!r.headers.authorization) throw Object.assign(new Error('Sign in required'), { statusCode: 401 });
      return { id: r.headers.authorization, email: null };
    } }));
    const { liveRoutes } = await import('../src/routes/live.ts');
    const calls: string[] = [], app = Fastify();
    liveRoutes(app, { async open() { calls.push('open'); }, async close() { calls.push('close'); }, state: () => 'listening' }, true, 400);
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    expect((await fetch(`${url}/api/live`)).status).toBe(401);
    const get = (u: string) => fetch(`${url}/api/live`, { headers: { authorization: u } });
    const [a, b] = await Promise.all([get('u1'), get('u2')]);
    expect(await Promise.all([a.text(), b.text()])).toEqual(['data: listening\n\n', 'data: listening\n\n']);
    await vi.waitFor(() => expect(calls).toEqual(['open', 'close']));
    await app.close();
  });
});
