/**
 * Resets a workspace's rooms and devices from a backup, for testing: deletes every room and device (and with them
 * sensors, readings, events and incidents), then recreates the same rooms, 3D layouts, devices (same names, so the
 * same MQTT topics: Wokwi projects keep working), thresholds, and Mon–Fri 08:00–18:00 access hours on every door.
 * Adds test employees with badge UIDs. New device secrets are generated and NOT printed (Wokwi test mode needs none).
 *
 * Usage: npx tsx tools/reset-demo.mts <org-slug> <backup.json> --yes
 * Always take a backup first: npx tsx tools/backup-org.ts <org-slug>
 */
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { deviceUsername, topicBase, sensorType } from '@echo/shared';
import { db, must } from '../apps/server/src/db.ts';
import { hashSecret, newDeviceSecret } from '../apps/server/src/secrets.ts';

const [slug, file, yes] = process.argv.slice(2);
if (!slug || !file || yes !== '--yes') { console.log('Usage: npx tsx tools/reset-demo.mts <org-slug> <backup.json> --yes'); process.exit(1); }
const b = JSON.parse(readFileSync(file, 'utf8'));
const org = must(await db().from('organizations').select('id, slug, settings').eq('slug', slug).single(), 'org') as { id: string; slug: string; settings: Record<string, unknown> | null };
if (b.org.id !== org.id) throw new Error('Backup belongs to another workspace');

// ---- delete
const oldDevices = must(await db().from('devices').select('id').eq('org_id', org.id), 'devices') as { id: string }[];
must(await db().from('incidents').delete().eq('org_id', org.id), 'incidents');
must(await db().from('device_events').delete().eq('org_id', org.id).is('device_id', null), 'orphan events');
if (oldDevices.length) must(await db().from('devices').delete().eq('org_id', org.id), 'devices');
must(await db().from('room_objects').delete().eq('org_id', org.id), 'room objects');
must(await db().from('rooms').delete().eq('org_id', org.id), 'rooms');
console.log(`deleted ${oldDevices.length} devices and their rooms`);

// ---- recreate
const SCHEDULE = { enabled: true, tz: 'Africa/Tunis', days: [1, 2, 3, 4, 5], start: '08:00', end: '18:00', severity: 'critical' };
const siteIds = new Set((must(await db().from('sites').select('id').eq('org_id', org.id), 'sites') as { id: string }[]).map(s => s.id));
const roomMap = new Map<string, string>();
for (const r of b.rooms) {
  const row = must(await db().from('rooms').insert({ org_id: org.id, site_id: siteIds.has(r.site_id) ? r.site_id : null, name: r.name, slug: r.slug,
    description: r.description, width_m: r.width_m, depth_m: r.depth_m, height_m: r.height_m }).select('id').single(), 'room') as { id: string };
  roomMap.set(r.id, row.id);
}
const objs = b.room_objects.map((o: Record<string, unknown>) => { const { id: _i, created_at: _c, updated_at: _u, ...rest } = o; return { ...rest, room_id: roomMap.get(o.room_id as string) }; });
if (objs.length) must(await db().from('room_objects').insert(objs), 'room objects');

let doors = 0;
for (const d of b.devices) {
  const roomId = d.room_id ? roomMap.get(d.room_id) ?? null : null;
  const room = b.rooms.find((r: { id: string }) => r.id === d.room_id);
  const id = randomUUID();
  const base = topicBase(org.slug, room?.slug ?? null, d.slug);
  must(await db().from('devices').insert({ id, org_id: org.id, room_id: roomId, name: d.name, slug: d.slug, description: d.description, hardware: d.hardware,
    mqtt_username: deviceUsername(id), topic_base: base, offline_after_s: d.offline_after_s, placed: d.placed,
    pos_x: d.pos_x, pos_y: d.pos_y, pos_z: d.pos_z, rotation_y: d.rotation_y }), 'device');
  must(await db().from('device_credentials').insert({ device_id: id, secret_hash: await hashSecret(newDeviceSecret()) }), 'credentials');
  must(await db().from('mqtt_topics').insert({ org_id: org.id, device_id: id, topic_base: base }), 'topic');
  for (const s of b.sensors.filter((x: { device_id: string }) => x.device_id === d.id)) {
    const sensor = must(await db().from('sensors').insert({ org_id: org.id, device_id: id, metric: s.metric, label: s.label ?? sensorType(s.metric)?.label ?? s.metric, hardware: s.hardware, enabled: s.enabled })
      .select('id').single(), 'sensor') as { id: string };
    const rule = b.alert_rules.find((r: { sensor_id: string }) => r.sensor_id === s.id);
    const notify = { ...(rule?.notify ?? { in_app: true }), ...(s.metric === 'door' ? { schedule: SCHEDULE } : {}) };
    if (s.metric === 'door') doors++;
    if (rule || s.metric === 'door') {
      const { id: _i, sensor_id: _s, created_at: _c, updated_at: _u, ...r } = rule ?? { enabled: true, hysteresis: 0, cooldown_s: 60, bool_severity: null };
      must(await db().from('alert_rules').insert({ ...r, org_id: org.id, sensor_id: sensor.id, notify }), 'rule');
    }
  }
  console.log(`  ${d.name} -> ${base}`);
}

// ---- test employees: UIDs of Wokwi's MFRC522 cards (Blue, Green, Yellow, Red card, Key Fob; the NFC Tag stays unknown)
const people = [
  { id: randomUUID(), name: 'Test Owner', uid: '01020304', role: 'Owner' },
  { id: randomUUID(), name: 'Sara Ben Ali', uid: '11223344', role: 'Network engineer' },
  { id: randomUUID(), name: 'Youssef Trabelsi', uid: '55667788', role: 'Technician' },
  { id: randomUUID(), name: 'Meriem Haddad', uid: 'AABBCCDD', role: 'NOC operator' },
  { id: randomUUID(), name: 'Karim Jaziri', uid: 'C0FFEE99', role: 'Security' }
];
must(await db().from('organizations').update({ settings: { ...(org.settings ?? {}), people } }).eq('id', org.id), 'people');
console.log(`recreated ${b.rooms.length} rooms, ${b.devices.length} devices, access hours on ${doors} doors, ${people.length} employees`);
