/**
 * Creates the test account for visitors: its own workspace with one building, three furnished rooms and five devices.
 * Running it again puts the workspace back to this state (deletes what was changed or recorded in it) and keeps the account.
 * The email and password come from teacher-account.txt, which is made on the first run and never goes to Git.
 *
 * Usage: node --env-file=.env --import tsx tools/demo/setup.mts [--reset]
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomInt, randomUUID } from 'node:crypto';
import { deviceUsername, sensorType, topicBase } from '@echo/shared';
import { createClient } from '@supabase/supabase-js';
import { config } from '../../apps/server/src/config.ts';
import { db, must } from '../../apps/server/src/db.ts';
import { hashSecret, newDeviceSecret } from '../../apps/server/src/secrets.ts';

const EMAIL = 'teacher@echo-chamber.example', FILE = 'teacher-account.txt', SLUG = 'demo-data-center';
const here = (f: string) => new URL(f, import.meta.url);
const read = (f: string) => JSON.parse(readFileSync(here(f), 'utf8'));
type Pos = [x: number, y: number, z: number, turn: number];
const DEVICES: { name: string; slug: string; room: string; pos: Pos; about: string }[] = [
  { name: 'Hall Entrance', slug: 'hall-entrance', room: 'main-data-hall', pos: [0.9, 1.4, -3.9, 0], about: 'Door contact and badge reader at the entrance of the data hall' },
  { name: 'Rack Row A', slug: 'rack-row-a', room: 'main-data-hall', pos: [-3, 2.06, -0.75, 1.5708], about: 'On top of the left rack row' },
  { name: 'Rack Row B', slug: 'rack-row-b', room: 'main-data-hall', pos: [3, 2.06, -0.75, -1.5708], about: 'On top of the right rack row' },
  { name: 'Server Corner', slug: 'server-corner', room: 'operations-hub', pos: [4.95, 2.06, -4.3, 0], about: 'On the server racks of the operations room' },
  { name: 'Network Closet', slug: 'network-closet', room: 'network-closet', pos: [-1.2, 2.06, -1.3, 0], about: 'On the network rack' }
];
const LIMITS: Record<string, object> = {
  temp: { warn_high: 28, crit_high: 32, hysteresis: 1, cooldown_s: 60 },
  humidity: { warn_high: 60, crit_high: 70, warn_low: 30, crit_low: 20, hysteresis: 3, cooldown_s: 60 }
};

// ---- account
if (!existsSync(FILE)) {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789', part = () => Array.from({ length: 4 }, () => abc[randomInt(abc.length)]).join('');
  writeFileSync(FILE, `Echo Chamber: test account\n\nEmail:    ${EMAIL}\nPassword: Echo-${part()}-${part()}-${part()}\n`);
}
const password = /^Password:\s*(\S+)/m.exec(readFileSync(FILE, 'utf8'))![1]!;
const signIn = () => createClient(config.supabaseUrl, config.supabasePublishableKey, { auth: { persistSession: false } }).auth.signInWithPassword({ email: EMAIL, password });
let userId = (await signIn()).data.user?.id;
if (!userId) {
  const { data, error } = await db().auth.admin.createUser({ email: EMAIL, password, email_confirm: true, user_metadata: { full_name: 'Teacher' } });
  if (error) throw new Error(`Could not create the account: ${error.message}`);
  userId = data.user.id;
}

// ---- workspace: only ever this one, and only when it belongs to the test account
const found = must(await db().from('organizations').select('id, created_by').eq('slug', SLUG).maybeSingle(), 'workspace') as { id: string; created_by: string } | null;
if (found && found.created_by !== userId) throw new Error(`The workspace "${SLUG}" belongs to somebody else`);
if (found && !process.argv.includes('--reset')) { console.log('The workspace exists already. Add --reset to put it back to the start.'); process.exit(0); }
if (found) must(await db().from('organizations').delete().eq('id', found.id), 'reset');
const org = must(await db().from('organizations').insert({ name: 'Demo Data Center', slug: SLUG, created_by: userId }).select('id').single(), 'workspace') as { id: string };
must(await db().from('organization_members').upsert({ org_id: org.id, user_id: userId, role: 'owner' }), 'member');
must(await db().from('profiles').update({ default_org_id: org.id }).eq('id', userId), 'profile');

// ---- building, rooms, furniture
const site = must(await db().from('sites').insert({ org_id: org.id, name: 'Main Building', description: 'Test building: a data hall, an operations room and a network closet' }).select('id').single(), 'building') as { id: string };
const rooms = new Map<string, string>();
for (const { room, objects } of read('rooms.json')) {
  const { id } = must(await db().from('rooms').insert({ ...room, org_id: org.id, site_id: site.id }).select('id').single(), 'room') as { id: string };
  rooms.set(room.slug, id);
  must(await db().from('room_objects').insert(objects.map((o: object) => ({ ...o, org_id: org.id, room_id: id }))), 'furniture');
}

// ---- devices
const links: Record<string, string> = existsSync(here('simulations.json')) ? read('simulations.json') : {};
const simulations: Record<string, string> = {};
for (const d of DEVICES) {
  const id = randomUUID(), base = topicBase(SLUG, d.room, d.slug), [x, y, z, turn] = d.pos;
  must(await db().from('devices').insert({ id, org_id: org.id, room_id: rooms.get(d.room), name: d.name, slug: d.slug, description: d.about, hardware: 'ESP32 (Wokwi)',
    mqtt_username: deviceUsername(id), topic_base: base, offline_after_s: 300, placed: true, pos_x: x, pos_y: y, pos_z: z, rotation_y: turn }), 'device');
  must(await db().from('device_credentials').insert({ device_id: id, secret_hash: await hashSecret(newDeviceSecret()) }), 'credentials');
  must(await db().from('mqtt_topics').insert({ org_id: org.id, device_id: id, topic_base: base }), 'topic');
  for (const metric of ['temp', 'humidity', 'door', 'motion']) {
    const s = must(await db().from('sensors').insert({ org_id: org.id, device_id: id, metric, label: sensorType(metric)!.label }).select('id').single(), 'sensor') as { id: string };
    if (LIMITS[metric]) must(await db().from('alert_rules').insert({ ...LIMITS[metric], org_id: org.id, sensor_id: s.id }), 'limits');
  }
  if (links[d.slug]) simulations[id] = links[d.slug]!;
  console.log(`  ${d.name}: ${base}${links[d.slug] ? '' : ' (no simulation yet)'}`);
}

// ---- badges: the cards that Wokwi's reader offers. The red card, the key fob and the NFC tag stay unknown, to show that alert.
const people = [['Ahmed Zouaghi', '01020304', 'Owner'], ['Mira Brahmi', '11223344', 'Owner'], ['Test Technician', '55667788', 'Technician']]
  .map(([name, uid, role]) => ({ id: randomUUID(), name, uid, role }));
must(await db().from('organizations').update({ settings: { people, simulations } }).eq('id', org.id), 'settings');
console.log(`Ready: 1 building, ${rooms.size} rooms, ${DEVICES.length} devices, ${Object.keys(simulations).length} simulations. Sign-in details: ${FILE}`);
