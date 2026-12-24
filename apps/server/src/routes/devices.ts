import type { FastifyInstance } from 'fastify';
import { readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  analyzeFirmware, customizeOriginalSketch, deviceUsername, FIRMWARE_EXTENSIONS, FIRMWARE_MAX_BYTES, generateEchoConfig, isValidSlug,
  redactSecrets, sensorType, slugify, topicBase
} from '@echo/shared';
import { audit, HttpError, requireMember, requireOwned, requireUser } from '../auth.ts';
import { config, mqttTls } from '../config.ts';
import { db, must } from '../db.ts';
import { hashSecret, newDeviceSecret } from '../secrets.ts';
import { deriveDeviceKey } from '../signing.ts';
import { externalCaCert } from '../ca.ts';
import type { DeviceLink as DeviceBroker } from '../device-cache.ts';

const uuid = z.string().uuid();
const metricList = z.array(z.string().refine(m => Boolean(sensorType(m)), 'unknown metric')).max(16);

export interface DeviceRow { id: string; org_id: string; room_id: string | null; name: string; slug: string; topic_base: string; mqtt_username: string }

async function orgSlug(orgId: string): Promise<string> {
  return must(await db().from('organizations').select('slug').eq('id', orgId).single(), 'org').slug;
}
async function roomSlug(orgId: string, roomId: string | null): Promise<string | null> {
  if (!roomId) return null;
  const r = must(await db().from('rooms').select('slug').eq('id', roomId).eq('org_id', orgId).maybeSingle(), 'room');
  if (!r) throw new HttpError(400, 'Room not found in this workspace');
  return r.slug;
}
async function uniqueDeviceSlug(orgId: string, name: string, excludeId?: string): Promise<string> {
  const base = slugify(name, 'device').slice(0, 28).replace(/-+$/, '') || 'device';
  const rows = must(await db().from('devices').select('id, slug').eq('org_id', orgId).like('slug', `${base}%`), 'slugs') ?? [];
  const taken = new Set(rows.filter((r: { id: string }) => r.id !== excludeId).map((r: { slug: string }) => r.slug));
  if (!taken.has(base)) return base;
  for (let i = 2; i < 1000; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
  throw new HttpError(409, 'Too many devices with this name');
}

export function brokerInfo() {
  if (config.mqtt.mode === 'hivemq') {
    const e = config.mqtt.external;
    return { host: e.host, port: e.port, tls: e.tls, caCert: e.tls ? externalCaCert() : null, signed: true };
  }
  const tls = mqttTls();
  return { host: config.mqtt.publicHost, port: tls ? config.mqtt.tlsPort : config.mqtt.port, tls, caCert: config.mqtt.caCert, signed: false };
}

/** On a shared broker: the device's signing key. Derived from the stored credential hash; like the secret it is only
 *  handed out right after creation or rotation. */
async function signingKey(device: DeviceRow): Promise<string | null> {
  if (!brokerInfo().signed) return null;
  const cred = must(await db().from('device_credentials').select('secret_hash').eq('device_id', device.id).single(), 'credential');
  return deriveDeviceKey(config.mqtt.signingKey, device.id, cred.secret_hash);
}
/** The same values as echo_config.h, for the setup assistant (which adds the Wi-Fi in the browser). Contains the key. */
async function deviceSettings(device: DeviceRow, secret: string) {
  const b = brokerInfo(), key = await signingKey(device);
  return { id: device.id, user: device.mqtt_username, host: b.host, port: b.port, tls: b.tls, ca: b.caCert, base: device.topic_base, key, pass: key ? null : secret };
}

async function configHeader(device: DeviceRow, secret: string | null): Promise<string> {
  const sensors = must(await db().from('sensors').select('metric').eq('device_id', device.id).eq('enabled', true), 'sensors') ?? [];
  const b = brokerInfo();
  const signing = b.signed ? { key: secret ? await signingKey(device) : null } : null;
  return generateEchoConfig({
    deviceId: device.id, deviceName: device.name, username: device.mqtt_username, password: secret, topicBase: device.topic_base,
    brokerHost: b.host, brokerPort: b.port, tls: b.tls, caCert: b.caCert, metrics: sensors.map((s: { metric: string }) => s.metric), signing
  });
}

/** Re-route a device to a new topic base, keeping the old one as a retired alias. History is keyed by device id, so nothing is lost. */
async function reroute(broker: DeviceBroker, device: DeviceRow, next: { name: string; slug: string; roomId: string | null; base: string }) {
  if (next.base !== device.topic_base) {
    const clash = must(await db().from('devices').select('id').eq('topic_base', next.base).neq('id', device.id).maybeSingle(), 'topic clash');
    if (clash) throw new HttpError(409, 'Another device already uses this topic');
  }
  must(await db().from('devices').update({ name: next.name, slug: next.slug, room_id: next.roomId, topic_base: next.base }).eq('id', device.id), 'device update');
  if (next.base !== device.topic_base) {
    const now = new Date().toISOString();
    must(await db().from('mqtt_topics').update({ active: false, retired_at: now }).eq('device_id', device.id).eq('active', true), 'retire topic');
    must(await db().from('mqtt_topics').delete().eq('device_id', device.id).eq('topic_base', next.base).eq('active', false), 'drop old alias');
    must(await db().from('mqtt_topics').insert({ org_id: device.org_id, device_id: device.id, topic_base: next.base }), 'topic insert');
    await broker.invalidate(device.id);
    broker.publishConfig(device.topic_base, { topic_base: next.base }, device.id);
  }
}

export function deviceRoutes(app: FastifyInstance, broker: DeviceBroker) {
  // Analyze firmware before (or without) creating a device. Nothing is executed.
  app.post('/api/orgs/:orgId/firmware', async req => {
    const user = await requireUser(req);
    const orgId = uuid.parse((req.params as { orgId: string }).orgId);
    await requireMember(user.id, orgId, true);
    const file = await req.file({ limits: { fileSize: FIRMWARE_MAX_BYTES, files: 1 } });
    if (!file) throw new HttpError(400, 'No file uploaded');
    const filename = file.filename.replace(/[^\w.\- ]/g, '_').slice(0, 120);
    const ext = filename.slice(filename.lastIndexOf('.')).toLowerCase();
    if (!(FIRMWARE_EXTENSIONS as readonly string[]).includes(ext)) throw new HttpError(415, `Unsupported file type. Allowed: ${FIRMWARE_EXTENSIONS.join(', ')}`);
    const buf = await file.toBuffer();
    if (file.file.truncated) throw new HttpError(413, `File larger than ${FIRMWARE_MAX_BYTES / 1024} KB`);
    if (!buf.length) throw new HttpError(400, 'File is empty');
    if (buf.includes(0)) throw new HttpError(415, 'Binary files are not accepted. Upload source code (.ino/.cpp/.h) or a JSON config.');
    const content = new TextDecoder('utf-8', { fatal: false }).decode(buf);
    const analysis = analyzeFirmware(filename, content);
    const deviceField = (file.fields.deviceId as { value?: string } | undefined)?.value;
    let deviceId: string | null = null;
    if (deviceField) {
      const d = await requireOwned<DeviceRow>(user.id, 'devices', uuid.parse(deviceField), 'id, org_id', true);
      if (d.org_id !== orgId) throw new HttpError(400, 'Device belongs to another workspace');
      deviceId = d.id;
    }
    const row = must(await db().from('firmware_versions').insert({
      org_id: orgId, device_id: deviceId, filename, size_bytes: buf.length,
      sha256: createHash('sha256').update(buf).digest('hex'), content_redacted: redactSecrets(content), analysis, uploaded_by: user.id
    }).select('id, filename, size_bytes, sha256, analysis, created_at').single(), 'firmware insert');
    if (deviceId) must(await db().from('devices').update({ firmware_version_id: row.id }).eq('id', deviceId), 'link firmware');
    await audit(orgId, user.id, 'firmware_uploaded', 'firmware', row.id, { filename, deviceId, sensors: analysis.sensors.map(s => s.metric) });
    return row;
  });

  app.post('/api/orgs/:orgId/devices', async (req, reply) => {
    const user = await requireUser(req);
    const orgId = uuid.parse((req.params as { orgId: string }).orgId);
    await requireMember(user.id, orgId, true);
    const body = z.object({
      name: z.string().trim().min(1).max(80),
      roomId: uuid.nullable().default(null),
      description: z.string().trim().max(500).optional(),
      hardware: z.string().trim().max(80).optional(),
      metrics: metricList.default([]),
      firmwareVersionId: uuid.optional(),
      offlineAfterS: z.number().int().min(30).max(86400).optional()
    }).parse(req.body);
    const { count, error: countErr } = await db().from('devices').select('id', { count: 'exact', head: true }).eq('org_id', orgId);
    if (countErr) throw new Error(countErr.message);
    if ((count ?? 0) >= 500) throw new HttpError(409, 'Device limit (500) reached for this workspace');

    const [oSlug, rSlug, slug] = await Promise.all([orgSlug(orgId), roomSlug(orgId, body.roomId), uniqueDeviceSlug(orgId, body.name)]);
    const id = randomUUID();
    const base = topicBase(oSlug, rSlug, slug);
    const secret = newDeviceSecret();
    let firmware: { id: string } | null = null;
    if (body.firmwareVersionId) {
      firmware = must(await db().from('firmware_versions').select('id').eq('id', body.firmwareVersionId).eq('org_id', orgId).maybeSingle(), 'firmware');
      if (!firmware) throw new HttpError(400, 'Firmware upload not found');
    }
    const device = must(await db().from('devices').insert({
      id, org_id: orgId, room_id: body.roomId, name: body.name, slug, description: body.description ?? null,
      hardware: body.hardware ?? null, mqtt_username: deviceUsername(id), topic_base: base,
      offline_after_s: body.offlineAfterS ?? 120, firmware_version_id: firmware?.id ?? null
    }).select('*').single(), 'device insert');
    try {
      must(await db().from('device_credentials').insert({ device_id: id, secret_hash: await hashSecret(secret) }), 'credentials');
      must(await db().from('mqtt_topics').insert({ org_id: orgId, device_id: id, topic_base: base }), 'topic');
      const metrics = [...new Set(body.metrics)];
      if (metrics.length) must(await db().from('sensors').insert(metrics.map(m => ({ org_id: orgId, device_id: id, metric: m, label: sensorType(m)!.label }))), 'sensors');
      if (firmware) must(await db().from('firmware_versions').update({ device_id: id }).eq('id', firmware.id), 'firmware link');
    } catch (err) {
      await db().from('devices').delete().eq('id', id); // roll back: never leave a half-provisioned device
      throw err;
    }
    await audit(orgId, user.id, 'device_created', 'device', id, { name: body.name, topic_base: base });
    reply.code(201);
    return { device, secret, configHeader: await configHeader(device, secret), settings: await deviceSettings(device, secret), broker: brokerInfo() };
  });

  app.patch('/api/devices/:id', async req => {
    const user = await requireUser(req);
    const device = await requireOwned<DeviceRow>(user.id, 'devices', (req.params as { id: string }).id, 'id, org_id, room_id, name, slug, topic_base, mqtt_username', true);
    const body = z.object({ name: z.string().trim().min(1).max(80).optional(), roomId: uuid.nullable().optional() }).parse(req.body);
    const name = body.name ?? device.name;
    const roomId = body.roomId === undefined ? device.room_id : body.roomId;
    const slug = name !== device.name ? await uniqueDeviceSlug(device.org_id, name, device.id) : device.slug;
    const base = topicBase(await orgSlug(device.org_id), await roomSlug(device.org_id, roomId), slug);
    await reroute(broker, device, { name, slug, roomId, base });
    await audit(device.org_id, user.id, 'device_updated', 'device', device.id, { name, roomId, topic_base: base, previous_topic_base: device.topic_base });
    return must(await db().from('devices').select('*').eq('id', device.id).single(), 'device');
  });

  app.delete('/api/devices/:id', async (req, reply) => {
    const user = await requireUser(req);
    const device = await requireOwned<DeviceRow>(user.id, 'devices', (req.params as { id: string }).id, 'id, org_id, name', true);
    must(await db().from('devices').delete().eq('id', device.id), 'device delete');
    await broker.invalidate(device.id, { disconnect: true });
    await audit(device.org_id, user.id, 'device_deleted', 'device', device.id, { name: device.name });
    reply.code(204);
  });

  app.post('/api/devices/:id/credentials', async req => {
    const user = await requireUser(req);
    const device = await requireOwned<DeviceRow>(user.id, 'devices', (req.params as { id: string }).id, 'id, org_id, name, topic_base, mqtt_username', true);
    const secret = newDeviceSecret();
    must(await db().from('device_credentials').upsert({ device_id: device.id, secret_hash: await hashSecret(secret), rotated_at: new Date().toISOString() }), 'rotate');
    await broker.invalidate(device.id, { disconnect: true });
    await audit(device.org_id, user.id, 'device_secret_rotated', 'device', device.id, {});
    return { secret, configHeader: await configHeader(device, secret), settings: await deviceSettings(device, secret) };
  });

  app.get('/api/devices/:id/config', async req => {
    const user = await requireUser(req);
    const device = await requireOwned<DeviceRow>(user.id, 'devices', (req.params as { id: string }).id, 'id, org_id, name, topic_base, mqtt_username');
    return { configHeader: await configHeader(device, null), broker: brokerInfo() };
  });

  // The user's own reference sketch with this device's topics (firmware/original/sketch.ino). Contains no secrets.
  app.get('/api/devices/:id/sketch', async req => {
    const user = await requireUser(req);
    const device = await requireOwned<DeviceRow>(user.id, 'devices', (req.params as { id: string }).id, 'id, org_id, name, slug, topic_base');
    const source = await readFile(new URL('../../../../firmware/original/sketch.ino', import.meta.url), 'utf8')
      .catch(() => { throw new HttpError(500, 'Reference sketch firmware/original/sketch.ino is missing on the server.'); });
    const gas = Boolean(must(await db().from('sensors').select('id').eq('device_id', device.id).eq('metric', 'gas').eq('enabled', true).maybeSingle(), 'sensors'));
    const r = customizeOriginalSketch({ source, topicBase: device.topic_base, deviceSlug: device.slug, deviceName: device.name, gas });
    if (!r.ok) throw new HttpError(500, r.error);
    // Companion files for Wokwi / Arduino IDE (no secrets): libraries and the wiring diagram.
    const extra = async (rel: string) => readFile(new URL(`../../../../firmware/${rel}`, import.meta.url), 'utf8').catch(() => null);
    const files = [{ name: `${device.slug}.ino`, content: r.content },
      { name: 'libraries.txt', content: await extra('original/libraries.txt') }, { name: 'diagram.json', content: await extra('echo-node/diagram.json') }]
      .filter((f): f is { name: string; content: string } => f.content !== null);
    return {
      files,
      filename: `${device.slug}.ino`, content: r.content, topicBase: device.topic_base,
      // The reference sketch does not sign its messages: it is accepted only when the server allows unsigned messages.
      accepted: config.mqtt.mode === 'hivemq' && config.mqtt.acceptUnsigned
    };
  });

  app.post('/api/devices/:id/sensors', async req => {
    const user = await requireUser(req);
    const device = await requireOwned<DeviceRow>(user.id, 'devices', (req.params as { id: string }).id, 'id, org_id', true);
    const body = z.object({ metrics: metricList.min(1), hardware: z.string().trim().max(80).optional() }).parse(req.body);
    const rows = [...new Set(body.metrics)].map(m => ({ org_id: device.org_id, device_id: device.id, metric: m, label: sensorType(m)!.label, hardware: body.hardware ?? null }));
    const data = must(await db().from('sensors').upsert(rows, { onConflict: 'device_id,metric', ignoreDuplicates: true }).select('*'), 'sensors');
    await broker.invalidate(device.id);
    await audit(device.org_id, user.id, 'sensors_added', 'device', device.id, { metrics: body.metrics });
    return data;
  });

  app.delete('/api/devices/:id/sensors/:sensorId', async (req, reply) => {
    const user = await requireUser(req);
    const p = req.params as { id: string; sensorId: string };
    const device = await requireOwned<DeviceRow>(user.id, 'devices', p.id, 'id, org_id', true);
    must(await db().from('sensors').delete().eq('id', uuid.parse(p.sensorId)).eq('device_id', device.id), 'sensor delete');
    await broker.invalidate(device.id);
    await audit(device.org_id, user.id, 'sensor_removed', 'device', device.id, { sensorId: p.sensorId });
    reply.code(204);
  });

  // Changing a room's slug re-routes every device in it.
  app.patch('/api/rooms/:id/slug', async req => {
    const user = await requireUser(req);
    const room = await requireOwned<{ id: string; org_id: string; slug: string }>(user.id, 'rooms', (req.params as { id: string }).id, 'id, org_id, slug', true);
    const { slug } = z.object({ slug: z.string().refine(isValidSlug, 'lowercase letters, digits and dashes (max 32)') }).parse(req.body);
    if (slug === room.slug) return { slug };
    const taken = must(await db().from('rooms').select('id').eq('org_id', room.org_id).eq('slug', slug).maybeSingle(), 'slug check');
    if (taken) throw new HttpError(409, 'Another room already uses this identifier');
    must(await db().from('rooms').update({ slug }).eq('id', room.id), 'room slug');
    const devices = must(await db().from('devices').select('id, org_id, room_id, name, slug, topic_base, mqtt_username').eq('room_id', room.id), 'devices') ?? [];
    const oSlug = await orgSlug(room.org_id);
    for (const d of devices as DeviceRow[]) await reroute(broker, d, { name: d.name, slug: d.slug, roomId: d.room_id, base: topicBase(oSlug, slug, d.slug) });
    await audit(room.org_id, user.id, 'room_reslugged', 'room', room.id, { from: room.slug, to: slug, devices: devices.length });
    return { slug, rerouted: devices.length };
  });
}
