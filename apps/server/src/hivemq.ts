/**
 * External broker bridge (MQTT_MODE=hivemq), e.g. the public broker.hivemq.com.
 *
 * The server connects as an ordinary MQTT client and subscribes to echo/+/+/+/+. A public broker does not
 * authenticate anyone, so nothing about a message is trusted until its signature checks out:
 *
 *  - the topic base selects the candidate device (current base or a recently retired alias);
 *  - the payload must carry a valid HMAC from that device's signing key (see signing.ts), a fresh
 *    timestamp, and a signature not seen before (replay protection);
 *  - channel rules and the per-device rate limit are the same as for the embedded broker.
 *
 * Only then does the message reach the ingest pipeline. Config messages to a device are signed the same way.
 * Limitation: anyone who knows a topic can READ the data on a public broker. Use a private broker
 * (HiveMQ Cloud, or MQTT_MODE=embedded with TLS) for anything confidential.
 */
import mqtt, { type MqttClient } from 'mqtt';
import { randomBytes } from 'node:crypto';
import { parseTopic, RESERVED_CHANNELS, sensorType } from '@echo/shared';
import { config } from './config.ts';
import { DeviceCache, type DeviceLink } from './device-cache.ts';
import { deriveDeviceKey, ReplayGuard, signBody, splitSigned, verifySigned } from './signing.ts';
import type { DeviceCtx, Store } from './store.ts';
import type { Ingest } from './ingest.ts';
import type { EngineLog } from './engine.ts';

const KEY_TTL_MS = 60_000;
const SUBSCRIPTION = 'echo/+/+/+/+';
const MAX_PAYLOAD = 4096;
/** Nobody listened for longer than this: silence since then says nothing about a device. */
export const AWAY_MS = 30_000;

type KeyEntry = { id: string; key: string } | null;

export class HiveMqBridge implements DeviceLink {
  readonly mode = 'hivemq' as const;
  private client: MqttClient | null = null;
  private cache: DeviceCache;
  private keys = new Map<string, { entry: KeyEntry; until: number }>();
  private replay = new ReplayGuard();
  private rate = new Map<string, { windowStart: number; count: number; warned: boolean }>();
  private warned = new Map<string, number>();
  private aliasNotified = new Map<string, number>();
  private pruneTimer: NodeJS.Timeout | null = null;
  stats = { received: 0, accepted: 0, unsigned: 0, unknownTopic: 0, rejected: 0, lastRejection: '' };

  private listening: boolean;
  private sending = new Set<Promise<unknown>>();

  constructor(private store: Store, private ingest: Ingest, private log: EngineLog & { info(o: unknown, m?: string): void },
              private opts: { listen?: boolean; connectToSend?: boolean } = {}) {
    this.listening = opts.listen ?? true;
    this.cache = new DeviceCache(store);
  }

  device(id: string, fresh = false) { return this.cache.device(id, fresh); }

  status() {
    const e = config.mqtt.external;
    return { mode: this.mode, acceptUnsigned: config.mqtt.acceptUnsigned, broker: `${e.tls ? 'mqtts' : 'mqtt'}://${e.host}:${e.port}`, connected: Boolean(this.client?.connected) || Boolean(this.opts.connectToSend), listening: this.listening, ...this.stats };
  }

  async invalidate(deviceId: string) {
    this.cache.invalidate(deviceId);
    for (const [base, k] of this.keys) if (k.entry?.id === deviceId) this.keys.delete(base);
  }

  /** Signing key for a device id (derived; changes when the device secret is rotated). */
  private async keyForDevice(deviceId: string): Promise<string | null> {
    const hash = await this.store.deviceSecretHash(deviceId);
    return hash ? deriveDeviceKey(config.mqtt.signingKey, deviceId, hash) : null;
  }

  private async keyForBase(base: string): Promise<KeyEntry> {
    const c = this.keys.get(base);
    if (c && c.until > Date.now()) return c.entry;
    const d = await this.store.deviceByTopicBase(base);
    const entry = d ? { id: d.id, key: deriveDeviceKey(config.mqtt.signingKey, d.id, d.secretHash) } : null;
    this.keys.set(base, { entry, until: Date.now() + KEY_TTL_MS }); // unknown bases are cached too (cheap to ignore floods)
    return entry;
  }

  publishConfig(topicBase: string, body: object, deviceId: string) {
    const p: Promise<unknown> = this.publishSigned(`${topicBase}/config`, body, deviceId).catch(err => this.log.error({ err }, 'config publish failed')).finally(() => this.sending.delete(p));
    this.sending.add(p);
  }

  sendCommand(topicBase: string, body: object, deviceId: string) { return this.publishSigned(`${topicBase}/cmd`, body, deviceId); }

  private async publishSigned(topic: string, body: object, deviceId: string) {
    const key = await this.keyForDevice(deviceId);
    if (!key) throw new Error('this device has no key');
    const send = (c: MqttClient) => c.publishAsync(topic, signBody(key, topic, JSON.stringify({ ...body, t: Math.floor(Date.now() / 1000) })), { qos: 1, retain: false });
    if (this.client?.connected) { await send(this.client); return; }
    if (!this.opts.connectToSend) throw new Error('not connected to the message broker');
    const once = await mqtt.connectAsync(this.url(), { ...this.connectOptions(), reconnectPeriod: 0, connectTimeout: 8000 }); // no permanent connection here
    try { await send(once); } finally { await once.endAsync().catch(() => {}); }
  }

  /** Wait for messages that are still on their way out (needed where the process stops after an answer). */
  async settled() { await Promise.all(this.sending); }

  /** Start or stop reading device messages. The connection stays, so commands can still be sent. */
  async listen(on: boolean, awayMs = 0) {
    this.listening = on;
    if (on) { this.cache.clear(); this.keys.clear(); if (awayMs > AWAY_MS) this.lastOutage = Date.now(); }
    if (!this.client?.connected) return; // done on connect
    if (on) await this.client.subscribeAsync(SUBSCRIPTION, { qos: 1 }); else await this.client.unsubscribeAsync(SUBSCRIPTION);
  }

  private url() { const e = config.mqtt.external; return `${e.tls ? 'mqtts' : 'mqtt'}://${e.host}:${e.port}`; }
  private connectOptions() {
    const e = config.mqtt.external;
    return { clientId: `echo-server-${randomBytes(6).toString('hex')}`, username: e.username || undefined, password: e.password || undefined, protocolVersion: 4 as const, clean: true, keepalive: 30, connectTimeout: 15_000 };
  }

  private lastOutage = 0;
  /** Was the platform itself cut off from the broker since `t`? Then a silent device says nothing about the device. */
  outageSince(t: number) { return !this.client?.connected || this.lastOutage >= t; }

  async start() {
    const url = this.url();
    const client = mqtt.connect(url, { ...this.connectOptions(), reconnectPeriod: 5000 });
    this.client = client;
    client.on('message', (topic, payload) => void this.onMessage(topic, payload).catch(err => this.log.error({ err }, 'ingest failed')));
    client.on('close', () => { this.lastOutage = Date.now(); });
    client.on('reconnect', () => this.log.warn({ url }, 'reconnecting to external MQTT broker'));
    client.on('error', err => this.log.error({ err: err.message, url }, 'external MQTT broker error'));
    client.on('connect', () => {
      if (!this.listening) return this.log.info({ url }, 'connected to external MQTT broker (another server records the messages)');
      client.subscribe(SUBSCRIPTION, { qos: 1 }, err => err
        ? this.log.error({ err }, 'subscription to device topics failed')
        : this.log.info({ url, topics: SUBSCRIPTION }, 'connected to external MQTT broker (signed device messages)'));
    });
    this.pruneTimer = setInterval(() => this.replay.prune(), 60_000);
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`Could not connect to ${url} within 15 s. Check the internet connection or MQTT_EXTERNAL_* in .env.`)), 15_000);
      client.once('connect', () => { clearTimeout(t); resolve(); });
    });
  }

  async stop() {
    if (this.pruneTimer) clearInterval(this.pruneTimer);
    const c = this.client;
    this.client = null;
    await c?.endAsync().catch(() => {});
  }

  private reject(device: DeviceCtx | null, topic: string, reason: string) {
    this.stats.rejected++;
    this.stats.lastRejection = `${reason} (${topic})`;
    const k = `${topic}|${reason}`;
    if (Date.now() - (this.warned.get(k) ?? 0) < 60_000) return;
    this.warned.set(k, Date.now());
    this.log.warn({ device: device?.id, topic, reason }, 'MQTT message rejected');
  }

  private async onMessage(topic: string, raw: Buffer) {
    if (!this.listening) return;
    this.stats.received++;
    const parsed = parseTopic(topic);
    if (!parsed || parsed.channel === 'config' || parsed.channel === 'cmd') return; // these are server → device (our own messages)
    if (raw.length > MAX_PAYLOAD) return;
    const keyEntry = await this.keyForBase(parsed.base);
    if (!keyEntry) { this.stats.unknownTopic++; return; } // somebody else's echo/... traffic
    const payload = raw.toString('utf8');
    const device = await this.cache.device(keyEntry.id);
    if (!device) return;
    // Unsigned messages (the unmodified reference sketch) only when MQTT_ACCEPT_UNSIGNED=true. A message that
    // carries a signature is always verified, so a forged signature is still refused.
    const unsigned = config.mqtt.acceptUnsigned && !splitSigned(payload);
    const v = unsigned ? { ok: true as const, body: payload } : verifySigned(keyEntry.key, topic, payload);
    if (!v.ok) {
      this.reject(device, topic, v.reason);
      this.ingest.rejectMessage(device, parsed.channel, `${v.reason}: message not accepted from the shared broker`);
      return;
    }
    if (!unsigned && !this.replay.accept(splitSigned(payload)!.sig)) return this.reject(device, topic, 'replayed message');
    if (unsigned) this.stats.unsigned++;
    if (!(RESERVED_CHANNELS as readonly string[]).includes(parsed.channel) && !sensorType(parsed.channel)) {
      return this.reject(device, topic, 'unknown channel');
    }
    const now = Date.now();
    const r = this.rate.get(device.id) ?? { windowStart: now, count: 0, warned: false };
    if (now - r.windowStart >= 60_000) { r.windowStart = now; r.count = 0; r.warned = false; }
    r.count++;
    this.rate.set(device.id, r);
    if (r.count > config.mqtt.maxMsgsPerMinute) {
      if (!r.warned) { r.warned = true; this.log.warn({ device: device.id }, 'device rate limit exceeded'); }
      return;
    }
    if (parsed.base !== device.topicBase && now - (this.aliasNotified.get(parsed.base) ?? 0) > 30_000) {
      // A device still on a retired topic base: tell it where its topics live now (at most every 30 s).
      this.aliasNotified.set(parsed.base, now);
      this.publishConfig(parsed.base, { topic_base: device.topicBase }, device.id);
    }
    this.stats.accepted++;
    await this.ingest.handle(device, parsed.channel, v.body, new Date(now));
  }
}
