/**
 * Decides whether this server is the one that records device messages.
 *
 * With an external broker every running server sees every message. The lease in `server_lease` lets one of them record;
 * the others wait and take over when it stops. The built-in broker needs no lease: devices connect to that server only.
 *
 * Online (Netlify) there is no permanent server, so it runs only while somebody has the app open: see routes/live.ts.
 */
import { randomBytes } from 'node:crypto';
import type { EngineLog } from './engine.ts';

export interface LeaseStore {
  /** Take or renew. `null`: another server holds it. `freeSince`: when the previous holder stopped (ms). */
  take(holder: string, untilMs: number, nowMs: number): Promise<{ freeSince: number } | null>;
  release(holder: string, nowMs: number): Promise<void>;
}
export interface LiveJob {
  /** Start recording. `awayMs`: how long nobody was recording. */
  takeOver(awayMs: number): Promise<void>;
  /** Stop recording and save what is buffered. */
  standDown(): Promise<void>;
}

export const LEASE_MS = 20_000;
const RENEW_MS = 5000, WAIT_MS = 2000;

export class Live {
  readonly holder = randomBytes(8).toString('hex');
  leading = false;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private heldUntil = 0;
  private step: Promise<void> = Promise.resolve();

  constructor(private store: LeaseStore, private job: LiveJob, private log: EngineLog, private now: () => number = Date.now) {}

  async start() {
    if (this.running) return this.step;
    this.running = true;
    return this.next();
  }

  async stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.step;
    if (!this.leading || this.running) return; // started again meanwhile
    await this.down();
    await this.store.release(this.holder, this.now()).catch(err => this.log.error({ err }, 'could not hand over the message lease'));
  }

  private next(): Promise<void> {
    this.step = this.check().finally(() => {
      if (this.running) this.timer = setTimeout(() => void this.next(), this.leading ? RENEW_MS : WAIT_MS);
    });
    return this.step;
  }

  private async down() {
    this.leading = false;
    await this.job.standDown().catch(err => this.log.error({ err }, 'stopping the message listener failed'));
  }

  private async check() {
    const now = this.now();
    try {
      const got = await this.store.take(this.holder, now + LEASE_MS, now);
      if (!got) { if (this.leading) { this.log.warn({}, 'another server took over the device messages'); await this.down(); } return; }
      this.heldUntil = now + LEASE_MS;
      if (!this.leading) {
        await this.job.takeOver(Math.max(0, now - got.freeSince));
        this.leading = true;
      }
    } catch (err) {
      this.log.error({ err }, 'message lease check failed');
      if (this.leading && this.now() >= this.heldUntil) await this.down(); // someone else may hold it by now
    }
  }
}
