import Fastify from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { assertConfig, config, mqttTls } from './config.ts';
import { db } from './db.ts';
import { sendError } from './auth.ts';
import { supabaseStore } from './store.ts';
import { AlertEngine } from './engine.ts';
import { Ingest } from './ingest.ts';
import { DeviceBroker } from './broker.ts';
import { AWAY_MS, HiveMqBridge } from './hivemq.ts';
import { Live } from './live.ts';
import { supabaseLease } from './lease.ts';
import { liveRoutes } from './routes/live.ts';
import type { DeviceLink } from './device-cache.ts';
import { deviceRoutes } from './routes/devices.ts';
import { aiRoutes } from './routes/ai.ts';
import { aiConfigured } from './ai/groq.ts';
import { AccessControl, supabaseAccessStore } from './access.ts';
import { Notifier } from './push.ts';
import { accessRoutes } from './routes/access.ts';
import { SecurityMonitor, supabaseSecurityStore } from './security.ts';
import { securityRoutes } from './routes/security.ts';
import { setupRoutes } from './routes/setup.ts';
import { photoRoutes } from './routes/photo.ts';

/** Builds the API with everything behind it. Nothing listens or connects yet: index.ts and vercel.ts decide that. */
export async function createServer() {
  assertConfig();

  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL ?? 'info', redact: ['req.headers.authorization', 'req.headers.cookie'] },
    bodyLimit: 256 * 1024,
    trustProxy: config.onDemand || process.env.TRUST_PROXY === 'true'
  });
  const log = app.log;

  const engine = new AlertEngine(supabaseStore, log);
  const ingest = new Ingest(supabaseStore, engine, log);
  const access = new AccessControl(supabaseAccessStore);
  ingest.access = access;
  const notifier = new Notifier(log, access);
  engine.onCritical = inc => void notifier.critical(inc);
  const bridge = config.mqtt.mode === 'hivemq' ? new HiveMqBridge(supabaseStore, ingest, log, { listen: false, connectToSend: config.onDemand }) : null;
  const broker: DeviceLink = bridge ?? new DeviceBroker(supabaseStore, ingest, log);

  const security = new SecurityMonitor(supabaseSecurityStore, log, access, t => broker.outageSince(t));
  engine.onLost = (device, lastSeenAt) => void security.deviceLost(device, lastSeenAt);
  ingest.onBadge = (device, event) => void security.badge(device, event);

  await app.register(cors, { origin: config.webOrigin.split(',').map(s => s.trim()), credentials: false });
  await app.register(rateLimit, { max: 300, timeWindow: '1 minute' });
  await app.register(multipart, { limits: { fileSize: 512 * 1024, files: 1, fields: 5 } });

  app.addHook('onSend', async (_req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    reply.header('X-Frame-Options', 'DENY');
  });
  app.setErrorHandler((err, _req, reply) => sendError(reply, err));

  // Public, non-secret configuration for the web app (publishable key only).
  app.get('/api/public-config', async () => ({
    supabaseUrl: config.supabaseUrl,
    supabasePublishableKey: config.supabasePublishableKey,
    mqtt: config.mqtt.mode === 'hivemq'
      ? { mode: 'hivemq', host: config.mqtt.external.host, port: config.mqtt.external.port, tls: config.mqtt.external.tls, plaintext: !config.mqtt.external.tls, signed: true, acceptUnsigned: config.mqtt.acceptUnsigned }
      : { mode: 'embedded', host: config.mqtt.publicHost, port: config.mqtt.port, tlsPort: config.mqtt.tlsPort, tls: mqttTls(), plaintext: config.mqtt.allowPlaintext, signed: false },
    onDemand: config.onDemand,
    ai: { configured: aiConfigured(), model: aiConfigured() ? config.groq.model : null }
  }));

  app.get('/api/health', async (_req, reply) => {
    const t = Date.now();
    const { error } = await db().from('organizations').select('id', { head: true, count: 'exact' }).limit(1);
    const body = { ok: !error, database: error ? `error: ${error.message}` : `ok (${Date.now() - t} ms)`, mqtt: broker.status(), ingest: ingest.stats, ai: aiConfigured() };
    return reply.code(error ? 503 : 200).send(body);
  });

  deviceRoutes(app, broker);
  aiRoutes(app, engine);
  photoRoutes(app);
  accessRoutes(app, access, notifier);
  securityRoutes(app, access);
  setupRoutes(app, broker);

  // ---- recording device messages
  let tick: NodeJS.Timeout | null = null, prune: NodeJS.Timeout | null = null;
  const cleanUp = () => void db().rpc('prune_telemetry', { p_keep_days: config.telemetryRetentionDays })
    .then(({ data, error }) => error ? log.error({ err: error }, 'retention failed') : data && log.info({ deleted: data }, 'telemetry retention'));

  async function record(awayMs = 0) {
    access.reset();
    await engine.start();
    await bridge?.listen(true, awayMs);
    const seeds = [];
    for (const d of await supabaseStore.onlineDevices()) {
      const ctx = await broker.device(d.id);
      if (ctx) seeds.push({ device: ctx, lastSeen: d.last_seen_at ? Date.parse(d.last_seen_at) : Date.now() });
    }
    engine.seedOnline(seeds, awayMs > AWAY_MS ? Date.now() : 0);
    ingest.start();
    tick = setInterval(() => void engine.tick().catch(err => log.error({ err }, 'engine tick failed')), 10_000);
    prune = setInterval(cleanUp, 6 * 3600_000);
    if (config.onDemand) cleanUp(); // never runs six hours in a row there
  }
  async function rest() {
    if (tick) clearInterval(tick);
    if (prune) clearInterval(prune);
    await bridge?.listen(false).catch(() => {});
    await ingest.stop();
  }

  const live = bridge ? new Live(supabaseLease, { takeOver: record, standDown: rest }, log) : null;
  // One change at a time: a window can open while the last one is still closing.
  let wanted = false, on = false, queue: Promise<void> = Promise.resolve();
  const settle = () => queue = queue.catch(() => {}).then(async () => {
    if (wanted === on) return;
    if (wanted) { on = true; if (!live) await record(); await broker.start(); await live?.start(); }
    else { on = false; if (live) await live.stop(); else await rest(); await broker.stop(); }
  });
  const host = {
    open() { wanted = true; return settle(); },
    close() { wanted = false; return settle(); },
    state: () => !live || live.leading ? 'listening' as const : 'waiting' as const
  };
  liveRoutes(app, host);
  if (config.onDemand && bridge) app.addHook('onSend', async () => { await bridge.settled(); });

  if (existsSync(config.webDist)) {
    await app.register(fastifyStatic, { root: config.webDist, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found' });
      return reply.sendFile('index.html');
    });
  }

  return { app, log, host };
}
