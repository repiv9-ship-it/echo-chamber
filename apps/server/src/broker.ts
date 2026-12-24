/**
 * Embedded MQTT broker (Aedes) with per-device authentication and topic ACLs.
 *
 *  - Every client must authenticate with its device username + secret (scrypt-hashed in device_credentials).
 *  - A device may PUBLISH only to <its topic base>/<channel> (current base or a recently retired alias).
 *  - A device may SUBSCRIBE only to its own <base>/config.
 *  - Messages are never forwarded between devices: browsers get data from Supabase Realtime, not MQTT.
 */
import { Aedes, type Client } from 'aedes';
import { createServer as createNetServer, type Server as NetServer } from 'node:net';
import { createServer as createTlsServer } from 'node:tls';
import { parseTopic, RESERVED_CHANNELS, sensorType } from '@echo/shared';
import { config, mqttTls } from './config.ts';
import { verifySecret } from './secrets.ts';
import type { DeviceCtx, Store } from './store.ts';
import { DeviceCache, type DeviceLink } from './device-cache.ts';
import type { Ingest } from './ingest.ts';
import type { EngineLog } from './engine.ts';

type EchoClient = Client & { echoDeviceId?: string };

export class DeviceBroker implements DeviceLink {
  readonly mode = 'embedded' as const;
  aedes!: Aedes;
  private servers: NetServer[] = [];
  private rate = new Map<string, { windowStart: number; count: number; warned: boolean }>();
  private authFailures = new Map<string, { count: number; until: number }>();
  private cache: DeviceCache;

  constructor(private store: Store, private ingest: Ingest, private log: EngineLog & { info(o: unknown, m?: string): void }) {
    this.cache = new DeviceCache(store);
  }

  device(id: string, fresh = false): Promise<DeviceCtx | null> { return this.cache.device(id, fresh); }

  status() { return { mode: this.mode, clients: Object.keys((this.aedes as any)?.clients ?? {}).length }; }

  /** Called by API routes after a rename/move/delete so ACLs apply immediately. */
  async invalidate(deviceId: string, opts: { disconnect?: boolean } = {}) {
    this.cache.invalidate(deviceId);
    if (opts.disconnect) {
      for (const client of Object.values((this.aedes as any).clients ?? {}) as EchoClient[]) {
        if (client.echoDeviceId === deviceId) client.close();
      }
    }
  }

  /** Publish a server message to a device (only the device's own config topic is used). */
  publishConfig(topicBase: string, body: object, _deviceId?: string) {
    this.aedes.publish({ cmd: 'publish', topic: `${topicBase}/config`, payload: Buffer.from(JSON.stringify(body)), qos: 1, retain: true, dup: false }, err => {
      if (err) this.log.error({ err }, 'config publish failed');
    });
  }

  sendCommand(topicBase: string, body: object, _deviceId?: string) {
    return new Promise<void>((resolve, reject) => this.aedes.publish(
      { cmd: 'publish', topic: `${topicBase}/cmd`, payload: Buffer.from(JSON.stringify(body)), qos: 1, retain: false, dup: false },
      err => err ? reject(err) : resolve()));
  }
  outageSince() { return false; } // built in: up whenever the server is

  async start() {
    this.aedes = await Aedes.createBroker({
      id: 'echo-broker',
      authenticate: (client, username, password, done) => {
        void this.authenticate(client as EchoClient, username, password).then(ok => {
          if (ok) return done(null, true);
          const err = Object.assign(new Error('Bad username or password'), { returnCode: 4 as const });
          done(err as any, false);
        }).catch(err => {
          this.log.error({ err }, 'auth lookup failed');
          done(Object.assign(new Error('Server unavailable'), { returnCode: 3 as const }) as any, false);
        });
      },
      authorizePublish: (client, packet, done) => {
        void this.authorizePublish(client as EchoClient, packet.topic, packet.retain).then(
          err => done(err), err => done(err instanceof Error ? err : new Error('denied')));
      },
      authorizeSubscribe: (client, sub, done) => {
        void this.allowedSubscription(client as EchoClient, sub.topic).then(ok => done(null, ok ? sub : null), () => done(null, null));
      },
      // Never forward device messages to other clients; only server-originated config and command messages go out.
      authorizeForward: (client, packet) => (/\/(config|cmd)$/.test(packet.topic) ? packet : null)
    });

    this.aedes.on('publish', (packet, client) => {
      const c = client as EchoClient | null;
      if (!c?.echoDeviceId) return;
      const parsed = parseTopic(packet.topic);
      if (!parsed) return;
      const payload = Buffer.isBuffer(packet.payload) ? packet.payload.toString('utf8') : String(packet.payload);
      void this.device(c.echoDeviceId).then(d => d && this.ingest.handle(d, parsed.channel, payload))
        .catch(err => this.log.error({ err }, 'ingest failed'));
    });
    this.aedes.on('client', client => {
      const id = (client as EchoClient).echoDeviceId;
      if (id) void this.device(id).then(d => d && this.ingest.markConnected(d));
    });
    this.aedes.on('clientDisconnect', client => {
      const id = (client as EchoClient).echoDeviceId;
      if (id) void this.device(id).then(d => d && this.ingest.markDisconnected(d, 'MQTT session closed'));
    });
    this.aedes.on('clientError', (client, err) => this.log.warn({ client: client.id, err: err.message }, 'mqtt client error'));

    const handle = this.aedes.handle as unknown as (s: any) => void;
    if (config.mqtt.allowPlaintext) {
      const s = createNetServer(handle);
      await new Promise<void>(r => s.listen(config.mqtt.port, r));
      this.servers.push(s);
      this.log.warn({ port: config.mqtt.port }, 'MQTT plain TCP listener enabled (development only)');
    }
    if (mqttTls()) {
      const s = createTlsServer({ cert: config.mqtt.tlsCert!, key: config.mqtt.tlsKey!, minVersion: 'TLSv1.2' }, handle);
      await new Promise<void>(r => s.listen(config.mqtt.tlsPort, r));
      this.servers.push(s as unknown as NetServer);
      this.log.info({ port: config.mqtt.tlsPort }, 'MQTT TLS listener enabled');
    }
    if (!this.servers.length) throw new Error('No MQTT listener: enable MQTT_ALLOW_PLAINTEXT or configure TLS certificates.');
  }

  async stop() {
    await new Promise<void>(r => this.aedes.close(() => r())); // closes client sockets first
    await Promise.all(this.servers.map(s => new Promise<void>(r => s.close(() => r()))));
  }

  private async authenticate(client: EchoClient, username: string | undefined, password: Buffer | undefined): Promise<boolean> {
    if (!username || !password || username.length > 64 || password.length > 256) return false;
    const fail = this.authFailures.get(username);
    if (fail && fail.until > Date.now()) return false; // brute-force lockout
    const cred = await this.store.deviceByUsername(username);
    const ok = Boolean(cred && await verifySecret(password.toString('utf8'), cred.secretHash));
    if (!ok) {
      const count = (fail?.count ?? 0) + 1;
      this.authFailures.set(username, { count, until: count >= 5 ? Date.now() + 5 * 60_000 : 0 });
      this.log.warn({ username, clientId: client.id }, 'MQTT authentication failed');
      return false;
    }
    this.authFailures.delete(username);
    client.echoDeviceId = cred!.id;
    return true;
  }

  private async authorizePublish(client: EchoClient, topic: string, retain: boolean): Promise<Error | null> {
    if (!client?.echoDeviceId) return new Error('not authenticated');
    const d = await this.device(client.echoDeviceId);
    if (!d) { client.close(); return new Error('device removed'); }
    const parsed = parseTopic(topic);
    if (!parsed) return this.deny(d, topic, 'topic does not follow echo/<org>/<room>/<device>/<channel>');
    if (parsed.base !== d.topicBase && !d.aliases.includes(parsed.base)) return this.deny(d, topic, 'topic outside device namespace');
    if (!(RESERVED_CHANNELS as readonly string[]).includes(parsed.channel) && !sensorType(parsed.channel)) return this.deny(d, topic, 'unknown channel');
    if (parsed.channel === 'config' || parsed.channel === 'cmd') return this.deny(d, topic, `devices cannot publish ${parsed.channel}`);
    if (retain && parsed.channel !== 'status') return this.deny(d, topic, 'retain only allowed on status');
    // per-device rate limit
    const now = Date.now();
    const r = this.rate.get(d.id) ?? { windowStart: now, count: 0, warned: false };
    if (now - r.windowStart >= 60_000) { r.windowStart = now; r.count = 0; r.warned = false; }
    r.count++;
    this.rate.set(d.id, r);
    if (r.count > config.mqtt.maxMsgsPerMinute) {
      if (!r.warned) { r.warned = true; this.log.warn({ device: d.id }, 'device rate limit exceeded'); }
      return new Error('rate limited');
    }
    return null;
  }

  private deny(d: DeviceCtx, topic: string, reason: string): Error {
    this.log.warn({ device: d.id, topic, reason }, 'MQTT publish denied');
    return new Error(reason);
  }

  private async allowedSubscription(client: EchoClient, filter: string): Promise<boolean> {
    if (!client?.echoDeviceId) return false;
    const d = await this.device(client.echoDeviceId);
    if (!d) return false;
    if (filter === `${d.topicBase}/cmd`) return true;
    const ok = [d.topicBase, ...d.aliases].some(b => filter === `${b}/config`);
    if (ok && filter !== `${d.topicBase}/config`) {
      // Device is still on an old alias: tell it where its topics live now.
      setTimeout(() => this.publishConfig(filter.slice(0, -'/config'.length), { topic_base: d.topicBase }), 100);
    }
    return ok;
  }
}
