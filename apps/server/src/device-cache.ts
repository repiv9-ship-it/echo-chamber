/** Cached device contexts shared by the MQTT front ends (embedded broker or HiveMQ bridge). */
import type { DeviceCtx, Store } from './store.ts';

const CACHE_TTL_MS = 30_000;

export class DeviceCache {
  private cache = new Map<string, DeviceCtx>();
  private loading = new Map<string, Promise<DeviceCtx | null>>();
  constructor(private store: Store) {}

  /** Cached device context. Concurrent callers share one load, so every message sees the same live state. */
  device(id: string, fresh = false): Promise<DeviceCtx | null> {
    const c = this.cache.get(id);
    if (c && !fresh && Date.now() - c.loadedAt < CACHE_TTL_MS) return Promise.resolve(c);
    const pending = this.loading.get(id);
    if (pending && !fresh) return pending;
    const p = this.load(id).finally(() => { if (this.loading.get(id) === p) this.loading.delete(id); });
    this.loading.set(id, p);
    return p;
  }

  private async load(id: string): Promise<DeviceCtx | null> {
    const d = await this.store.loadDevice(id);
    const c = this.cache.get(id);
    if (!d) { this.cache.delete(id); return null; }
    if (c) { // keep live state that is ahead of the DB
      d.connection = c.connection;
      for (const [m, s] of c.sensors) { const n = d.sensors.get(m); if (n) { n.severity = s.severity; n.lastValue = s.lastValue; n.lastAt = s.lastAt; } }
      d.health = c.health;
    }
    this.cache.set(id, d);
    return d;
  }

  clear() { this.cache.clear(); this.loading.clear(); }
  invalidate(id: string) { this.cache.delete(id); this.loading.delete(id); }
}

/** What the API routes and startup code need from the device connectivity layer. */
export interface DeviceLink {
  readonly mode: 'embedded' | 'hivemq';
  device(id: string, fresh?: boolean): Promise<DeviceCtx | null>;
  invalidate(deviceId: string, opts?: { disconnect?: boolean }): Promise<void>;
  /** Tell a device (on its current or retired topic base) where its topics live now. */
  publishConfig(topicBase: string, body: object, deviceId: string): void;
  /** Send a command (switch an output) to a device on its current topic base. Rejects when it cannot be sent. */
  sendCommand(topicBase: string, body: object, deviceId: string): Promise<void>;
  /** Was the platform itself cut off from the devices since `t` (ms)? */
  outageSince(t: number): boolean;
  start(): Promise<void>;
  stop(): Promise<void>;
  status(): Record<string, unknown>;
}
