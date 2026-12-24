/**
 * Message signing for shared/public MQTT brokers (MQTT_MODE=hivemq).
 *
 * On a public broker anyone can publish on any topic, so the topic cannot identify a device.
 * Each device instead holds its own signing key and appends an HMAC-SHA256 to every JSON message:
 *
 *   body    = {"v":23.4,"t":1765460000}                (t = Unix seconds, required, NTP time)
 *   signed  = {"v":23.4,"t":1765460000,"sig":"<64 hex>"}
 *   sig     = HMAC-SHA256(key, topic + "\n" + body)
 *
 * The server verifies the signature, rejects messages whose `t` is more than MAX_SKEW_S away from its own
 * clock, and remembers recent signatures so a captured message cannot be replayed. The signing key is
 * derived from a server-side master key and the device's credential hash, so rotating the device secret
 * also rotates its signing key, and no extra key needs to be stored.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

/** Allowed clock difference. Generous because simulated devices (Wokwi) run slower than real time between NTP syncs. */
export const MAX_SKEW_S = 300;
const SIG_FIELD = ',"sig":"';

export function deriveDeviceKey(masterKey: string, deviceId: string, secretHash: string): string {
  return createHmac('sha256', masterKey).update(`echo-device-signing/v1\n${deviceId}\n${secretHash}`).digest('hex');
}

export function signature(keyHex: string, topic: string, body: string): string {
  return createHmac('sha256', Buffer.from(keyHex, 'hex')).update(`${topic}\n${body}`).digest('hex');
}

/** Sign a JSON object body (must end with "}"). */
export function signBody(keyHex: string, topic: string, body: string): string {
  if (!body.endsWith('}')) throw new Error('signed bodies must be JSON objects');
  return `${body.slice(0, -1)}${SIG_FIELD}${signature(keyHex, topic, body)}"}`;
}

export type VerifyResult = { ok: true; body: string; t: number } | { ok: false; reason: string };

/** Split a signed payload. Returns the body exactly as it was signed. */
export function splitSigned(payload: string): { body: string; sig: string } | null {
  const i = payload.lastIndexOf(SIG_FIELD);
  if (i < 0 || !payload.endsWith('"}')) return null;
  const sig = payload.slice(i + SIG_FIELD.length, -2);
  if (!/^[0-9a-f]{64}$/.test(sig)) return null;
  return { body: `${payload.slice(0, i)}}`, sig };
}

export function verifySigned(keyHex: string, topic: string, payload: string, nowMs = Date.now()): VerifyResult {
  const parts = splitSigned(payload.trim());
  if (!parts) return { ok: false, reason: 'unsigned' };
  const expected = Buffer.from(signature(keyHex, topic, parts.body), 'hex');
  if (!timingSafeEqual(expected, Buffer.from(parts.sig, 'hex'))) return { ok: false, reason: 'bad signature' };
  let t: unknown;
  try { t = JSON.parse(parts.body).t; } catch { return { ok: false, reason: 'malformed JSON' }; }
  if (typeof t !== 'number' || !Number.isFinite(t)) return { ok: false, reason: 'missing timestamp "t"' };
  if (Math.abs(nowMs / 1000 - t) > MAX_SKEW_S) return { ok: false, reason: 'stale or future timestamp' };
  return { ok: true, body: parts.body, t };
}

/** Remembers recently accepted signatures (replay protection within the time window). */
export class ReplayGuard {
  private seen = new Map<string, number>();
  constructor(private ttlMs = (MAX_SKEW_S * 2 + 10) * 1000, private max = 200_000) {}
  /** Returns false if this signature was already accepted. */
  accept(sig: string, now = Date.now()): boolean {
    if (this.seen.has(sig)) return false;
    if (this.seen.size >= this.max) this.prune(now, true);
    this.seen.set(sig, now + this.ttlMs);
    return true;
  }
  prune(now = Date.now(), force = false) {
    for (const [k, exp] of this.seen) if (exp <= now || (force && this.seen.size > this.max / 2)) this.seen.delete(k);
  }
}
