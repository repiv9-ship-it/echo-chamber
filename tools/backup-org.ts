/**
 * Exports every row a workspace owns to backups/<org>-<time>.json, page by page, and checks the row counts.
 * Usage: npx tsx tools/backup-org.ts [org-slug]   (lists workspaces when no slug is given)
 * Contains no credentials: device secrets are stored only as hashes and are not exported.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { db, must } from '../apps/server/src/db.ts';

const slug = process.argv[2];
const orgs = must(await db().from('organizations').select('*'), 'orgs') as { id: string; slug: string; name: string }[];
if (!slug) { console.log(orgs.map(o => `${o.slug}\t${o.name}`).join('\n')); process.exit(0); }
const org = orgs.find(o => o.slug === slug);
if (!org) throw new Error(`No workspace ${slug}`);
const out: Record<string, unknown> = { org, exportedAt: new Date().toISOString() };
const TABLES = ['sites', 'rooms', 'room_objects', 'devices', 'sensors', 'alert_rules', 'mqtt_topics', 'incidents', 'threshold_suggestions', 'firmware_versions', 'reports', 'ai_analyses', 'device_events', 'activity_log', 'telemetry'];
/** Added by migration 20261223120000; ordered by the column given. */
const NEWER: Record<string, string> = { device_configs: 'device_id', room_access_grants: 'id', security_cases: 'id', security_case_people: 'id', security_case_log: 'id' };
const PAGE = 1000;                                       // Supabase returns at most 1000 rows per request
async function all(t: string): Promise<unknown[]> {
  const { count, error } = await db().from(t).select('*', { count: 'exact', head: true }).eq('org_id', org!.id);
  if (error || count === null) throw new Error(`${t}: ${error?.message ?? 'no count'}`);
  const rows: unknown[] = [];
  for (let from = 0; from < count; from += PAGE) rows.push(...must(await db().from(t).select('*').eq('org_id', org!.id).order(NEWER[t] ?? 'id').range(from, from + PAGE - 1), t) as unknown[]);
  if (rows.length < count) throw new Error(`${t}: read ${rows.length} of ${count} rows, backup not written`);
  return rows;
}
const has = await Promise.all(Object.keys(NEWER).map(async t => (await db().from(t).select('org_id').limit(1)).error ? null : t));
await Promise.all([...TABLES, ...has.filter(t => t !== null)].map(async t => { out[t] = await all(t); }));
mkdirSync('backups', { recursive: true });
const file = `backups/${org.slug}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
writeFileSync(file, JSON.stringify(out));
console.log(file, Object.fromEntries(Object.entries(out).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, (v as unknown[]).length])));
