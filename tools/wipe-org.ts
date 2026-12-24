/**
 * Empties one workspace: every building, room, device, reading, incident, report, log and badge person.
 * The workspace itself, its members, their logins and their phone notification registrations stay.
 * Refuses to run unless the given backup holds this workspace and at least as many rows as the database has now.
 * Usage: npx tsx --env-file=.env tools/wipe-org.ts <org-slug> <backup.json> --yes
 */
import { readFileSync } from 'node:fs';
import { db, must } from '../apps/server/src/db.ts';

const [slug, file, yes] = process.argv.slice(2);
if (!slug || !file || yes !== '--yes') { console.log('Usage: wipe-org.ts <org-slug> <backup.json> --yes'); process.exit(1); }
const backup = JSON.parse(readFileSync(file, 'utf8'));
const org = must(await db().from('organizations').select('id, settings').eq('slug', slug).single(), 'org') as { id: string; settings: Record<string, unknown> | null };
if (backup.org.id !== org.id) throw new Error('This backup belongs to another workspace');
// children first; the activity log last because deleting can add entries to it
const TABLES = ['telemetry', 'incidents', 'threshold_suggestions', 'ai_analyses', 'reports', 'device_events', 'alert_rules', 'sensors', 'mqtt_topics', 'firmware_versions', 'devices', 'room_objects', 'rooms', 'sites', 'activity_log'];
const count = async (t: string) => { const { count: n, error } = await db().from(t).select('*', { count: 'exact', head: true }).eq('org_id', org.id); if (error) throw new Error(`${t}: ${error.message}`); return n ?? 0; };
for (const t of TABLES) if (!Array.isArray(backup[t]) || await count(t) > backup[t].length) throw new Error(`The backup does not cover ${t}: take a new one first`);

for (const t of TABLES) {
  if (t === 'telemetry') {
    // in batches: one big delete would hit the statement timeout
    for (;;) {
      const ids = (must(await db().from(t).select('id').eq('org_id', org.id).order('id').limit(1000), t) as { id: number }[]).map(r => r.id);
      if (!ids.length) break;
      must(await db().from(t).delete().eq('org_id', org.id).gte('id', ids[0]).lte('id', ids.at(-1)!), t);
    }
  } else must(await db().from(t).delete().eq('org_id', org.id), t);
}
const { people: _people, ...settings } = org.settings ?? {};
must(await db().from('organizations').update({ settings }).eq('id', org.id), 'badge people');
const left = Object.fromEntries(await Promise.all(TABLES.map(async t => [t, await count(t)] as const)));
console.log('rows left', left);
if (Object.values(left).some(n => n > 0)) process.exitCode = 1;
