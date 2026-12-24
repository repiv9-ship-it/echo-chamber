/**
 * Runs the real migrations on an embedded Postgres (PGlite) with a minimal Supabase-like `auth` schema,
 * then checks tenant isolation and the guard triggers as the `authenticated` role.
 *   npx vitest run tools/dbtest
 */
import { PGlite } from '@electric-sql/pglite';
import { readdirSync, readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';

const dir = new URL('../../supabase/migrations/', import.meta.url);
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
let db: PGlite;

async function as<T = any>(user: string | null, sql: string, params: unknown[] = []): Promise<T[]> {
  await db.exec(user
    ? `set role authenticated; select set_config('request.jwt.claim.sub', '${user}', false);`
    : `reset role; select set_config('request.jwt.claim.sub', '', false);`);
  try {
    return (await db.query<T>(sql, params)).rows;
  } finally {
    await db.exec('reset role;');
  }
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, anon; grant execute on function auth.uid() to authenticated, anon;
    grant usage on schema public to authenticated, anon;
  `);
  for (const f of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
    const sql = readFileSync(new URL(f, dir), 'utf8').replace(/create extension if not exists pgcrypto;/g, '');
    await db.exec(sql);
  }
  await db.exec(`insert into auth.users (id, email) values ('${A}', 'a@x.test'), ('${B}', 'b@x.test');`);
});

describe('schema & RLS', () => {
  let orgA: string, orgB: string, roomA: string, deviceA: string, sensorA: string;

  it('creates profiles via trigger and workspaces via RPC', async () => {
    expect((await as(null, 'select count(*)::int n from public.profiles'))[0].n).toBe(2);
    orgA = (await as<any>(A, `select id from public.create_organization('Ahmed Labs', 'ahmed')`))[0].id;
    orgB = (await as<any>(B, `select id from public.create_organization('Beta', 'beta')`))[0].id;
    expect(orgA).toBeTruthy();
    await expect(as(A, `select public.create_organization('X', 'ahmed')`)).rejects.toThrow();
    await expect(as(A, `select public.create_organization('X', 'admin')`)).rejects.toThrow();
  });

  it('isolates organizations', async () => {
    expect((await as(A, 'select slug from public.organizations')).map((r: any) => r.slug)).toEqual(['ahmed']);
    expect((await as(B, 'select slug from public.organizations')).map((r: any) => r.slug)).toEqual(['beta']);
    await expect(as(A, `update public.organizations set slug = 'zzz' where id = $1`, [orgA])).rejects.toThrow(/slug/);
  });

  it('lets members manage rooms only in their org', async () => {
    roomA = (await as<any>(A, `insert into public.rooms (org_id, name, slug) values ($1, 'Room 1', 'r1') returning id`, [orgA]))[0].id;
    await expect(as(B, `insert into public.rooms (org_id, name, slug) values ($1, 'Evil', 'evil')`, [orgA])).rejects.toThrow();
    expect(await as(B, 'select * from public.rooms')).toEqual([]);
    const upd = await as(B, `update public.rooms set name = 'pwned' where id = $1 returning id`, [roomA]);
    expect(upd).toEqual([]);
    await as(A, `insert into public.room_objects (org_id, room_id, kind, x, z) values ($1, $2, 'rack', 1, 2)`, [orgA, roomA]);
    // room of org A cannot be referenced from org B's objects (composite FK)
    await expect(as(null, `insert into public.room_objects (org_id, room_id, kind) values ($1, $2, 'rack')`, [orgB, roomA])).rejects.toThrow();
  });

  it('only lets the server create devices, telemetry and incidents', async () => {
    await expect(as(A, `insert into public.devices (org_id, name, slug, mqtt_username, topic_base) values ($1,'d','d','u','echo/ahmed/r1/d')`, [orgA])).rejects.toThrow();
    deviceA = (await as<any>(null, `insert into public.devices (org_id, room_id, name, slug, mqtt_username, topic_base) values ($1,$2,'Device 2','dev2','dev_x','echo/ahmed/r1/dev2') returning id`, [orgA, roomA]))[0].id;
    sensorA = (await as<any>(null, `insert into public.sensors (org_id, device_id, metric) values ($1,$2,'temp') returning id`, [orgA, deviceA]))[0].id;
    await as(null, `insert into public.device_credentials (device_id, secret_hash) values ($1, 'x')`, [deviceA]);
    await expect(as(A, `insert into public.telemetry (org_id, device_id, sensor_id, value, recorded_at) values ($1,$2,$3,1,now())`, [orgA, deviceA, sensorA])).rejects.toThrow();
    await as(null, `insert into public.telemetry (org_id, device_id, sensor_id, value, recorded_at) values ($1,$2,$3,21.5,now())`, [orgA, deviceA, sensorA]);
    expect((await as(A, 'select value from public.telemetry')).length).toBe(1);
    expect(await as(B, 'select value from public.telemetry')).toEqual([]);
  });

  it('hides device credentials from every client', async () => {
    await expect(as(A, 'select * from public.device_credentials')).rejects.toThrow();
  });

  it('allows placement but not routing changes from the client', async () => {
    const r = await as(A, `update public.devices set pos_x = 3, placed = true, description = 'Top of rack' where id = $1 returning pos_x`, [deviceA]);
    await expect(as(A, `update public.devices set name = 'x' where id = $1`, [deviceA])).rejects.toThrow(/managed by the server/);
    await expect(as(A, `update public.rooms set slug = 'r9' where id = $1`, [roomA])).rejects.toThrow(/slug/);
    await as(A, `update public.rooms set name = 'Room One' where id = $1`, [roomA]);
    expect(Number((r[0] as any).pos_x)).toBe(3);
    await expect(as(A, `update public.devices set topic_base = 'echo/beta/x/y' where id = $1`, [deviceA])).rejects.toThrow(/managed by the server/);
    await expect(as(A, `update public.devices set health = 'normal', connection = 'online' where id = $1`, [deviceA])).rejects.toThrow();
    expect(await as(B, `update public.devices set pos_x = 9 where id = $1 returning id`, [deviceA])).toEqual([]);
  });

  it('enforces alert rule ownership and ordering', async () => {
    await as(A, `insert into public.alert_rules (org_id, sensor_id, warn_high, crit_high) values ($1,$2,28,32)`, [orgA, sensorA]);
    await expect(as(B, `insert into public.alert_rules (org_id, sensor_id, warn_high) values ($1,$2,1)`, [orgB, sensorA])).rejects.toThrow();
    await expect(as(A, `update public.alert_rules set crit_high = 10 where sensor_id = $1`, [sensorA])).rejects.toThrow();
  });

  it('deduplicates open incidents and guards transitions', async () => {
    const ins = `insert into public.incidents (org_id, device_id, sensor_id, kind, severity, peak_severity, title) values ($1,$2,$3,'threshold','warning','warning','t') returning id`;
    const id = (await as<any>(null, ins, [orgA, deviceA, sensorA]))[0].id;
    await expect(as(null, ins, [orgA, deviceA, sensorA])).rejects.toThrow(/duplicate|unique/);
    await expect(as(A, `update public.incidents set severity = 'critical' where id = $1`, [id])).rejects.toThrow();
    const ack = await as<any>(A, `update public.incidents set status = 'acknowledged' where id = $1 returning acknowledged_by`, [id]);
    expect(ack[0].acknowledged_by).toBe(A);
    await expect(as(A, `update public.incidents set status = 'open' where id = $1`, [id])).rejects.toThrow(/invalid/);
    const res = await as<any>(A, `update public.incidents set status = 'resolved', resolution_note = 'fixed fan' where id = $1 returning resolved_by`, [id]);
    expect(res[0].resolved_by).toBe(A);
    // a new incident may open once the previous one is resolved
    await as(null, ins, [orgA, deviceA, sensorA]);
    expect(await as(B, 'select * from public.incidents')).toEqual([]);
    const log = await as<any>(A, `select action from public.activity_log where entity_type = 'incident' order by id`);
    expect(log.map((l: any) => l.action)).toEqual(['incident_acknowledged', 'incident_resolved']);
  });

  it('serves bucketed telemetry only to members', async () => {
    const q = `select * from public.telemetry_series($1, now() - interval '1 hour', now() + interval '1 minute', 60)`;
    expect((await as(A, q, [sensorA])).length).toBe(1);
    expect(await as(B, q, [sensorA])).toEqual([]);
  });

  it('cascades deletion of a device', async () => {
    await as(A, 'delete from public.devices where id = $1', [deviceA]);
    expect((await as<any>(null, 'select count(*)::int n from public.telemetry'))[0].n).toBe(0);
    expect((await as<any>(null, 'select count(*)::int n from public.device_credentials'))[0].n).toBe(0);
  });

  it('keeps assistant chats private to their author but shares incident analyses', async () => {
    const C = '33333333-3333-3333-3333-333333333333';
    await as(null, `insert into auth.users (id, email) values ($1, 'c@x.test')`, [C]);
    await as(null, `insert into public.organization_members (org_id, user_id, role) values ($1, $2, 'viewer')`, [orgA, C]);
    await as(null, `insert into public.ai_analyses (org_id, scope, question, answer, created_by) values ($1, 'chat', 'secret q', 'a', $2), ($1, 'incident', 'Explain', 'b', $2)`, [orgA, A]);
    expect((await as<any>(A, 'select scope from public.ai_analyses order by scope')).map(r => r.scope)).toEqual(['chat', 'incident']);
    expect((await as<any>(C, 'select scope from public.ai_analyses')).map(r => r.scope)).toEqual(['incident']);
    expect(await as(B, 'select * from public.ai_analyses')).toEqual([]);
    // a viewer cannot edit or rename anything
    expect(await as(C, `update public.organizations set name = 'x' where id = $1 returning id`, [orgA])).toEqual([]);
    await expect(as(C, `insert into public.rooms (org_id, name, slug) values ($1, 'v', 'v')`, [orgA])).rejects.toThrow();
  });

  it('keeps permissions, device builds and security cases inside the workspace, and evidence unchanged', async () => {
    const C = '33333333-3333-3333-3333-333333333333';      // viewer of org A (added above)
    const dev = (await as<any>(null, `insert into public.devices (org_id, room_id, name, slug, mqtt_username, topic_base) values ($1,$2,'D9','d9','dev_9','echo/ahmed/r1/d9') returning id`, [orgA, roomA]))[0].id;
    await as(null, `insert into public.device_configs (device_id, org_id, board, parts) values ($1,$2,'esp32-devkit','[{"part":"dht22","pins":{"data":15}}]')`, [dev, orgA]);
    await as(null, `insert into public.room_access_grants (org_id, room_id, person_id, person_name) values ($1,$2,'p1','Sara')`, [orgA, roomA]);
    // one active grant per person and room; other workspaces cannot use this room
    await expect(as(null, `insert into public.room_access_grants (org_id, room_id, person_id, person_name) values ($1,$2,'p1','Sara')`, [orgA, roomA])).rejects.toThrow(/duplicate|unique/);
    await expect(as(null, `insert into public.room_access_grants (org_id, room_id, person_id, person_name) values ($1,$2,'p2','Eve')`, [orgB, roomA])).rejects.toThrow();
    const id = (await as<any>(null, `insert into public.security_cases (org_id, room_id, device_id, kind, title, report, evidence, dedupe_key, occurred_at) values ($1,$2,$3,'failure_after_access','t','r','[{"a":1}]','k',now()) returning id`, [orgA, roomA, dev]))[0].id;
    await as(null, `insert into public.security_case_people (org_id, case_id, subject_type, subject_id, name, relevance) values ($1,$2,'person','p1','Sara','low')`, [orgA, id]);
    await as(null, `insert into public.security_case_log (org_id, case_id, actor_id, action, note) values ($1,$2,$3,'note','x')`, [orgA, id, A]);
    await expect(as(null, `insert into public.security_case_people (org_id, case_id, subject_type, subject_id, name, relevance) values ($1,$2,'person','p1','Sara','low')`, [orgB, id])).rejects.toThrow();

    for (const t of ['room_access_grants', 'security_cases', 'security_case_people', 'security_case_log']) {
      expect((await as(A, `select org_id from public.${t}`)).length, t).toBe(1);
      expect(await as(C, `select org_id from public.${t}`), `${t} viewer`).toEqual([]);
      expect(await as(B, `select org_id from public.${t}`), `${t} other workspace`).toEqual([]);
      await expect(as(A, `delete from public.${t}`), t).rejects.toThrow(/permission/);
    }
    await as(null, `insert into public.activity_log (org_id, action, entity_type, details) values ($1,'security_person_review','security_case','{"name":"Sara"}'), ($1,'device_updated','device','{}'), ($1,'plain',null,'{}')`, [orgA]);
    const seen = async (who: string) => (await as<any>(who, `select action from public.activity_log where action in ('security_person_review','device_updated','plain')`)).length;
    expect([await seen(A), await seen(C), await seen(B)]).toEqual([3, 2, 0]); // a viewer is not told who was reviewed
    expect((await as(C, 'select board from public.device_configs')).length).toBe(1);
    expect(await as(B, 'select board from public.device_configs')).toEqual([]);
    await expect(as(A, `update public.device_configs set board = 'x-y'`)).rejects.toThrow(/permission/);
    await expect(as(A, `update public.security_cases set status = 'dismissed'`)).rejects.toThrow(/permission/);

    await as(null, `update public.security_cases set status = 'investigating' where id = $1`, [id]);
    await expect(as(null, `update public.security_cases set evidence = '[]' where id = $1`, [id])).rejects.toThrow(/cannot be changed/);
    await expect(as(null, `update public.security_case_log set note = 'y'`)).rejects.toThrow(/cannot be changed/);
    // the case and its evidence outlive the device
    await as(A, 'delete from public.devices where id = $1', [dev]);
    expect((await as<any>(A, 'select device_id, evidence from public.security_cases'))[0]).toEqual({ device_id: null, evidence: [{ a: 1 }] });
    await as(A, `update public.rooms set access_mode = 'restricted' where id = $1`, [roomA]);
    await expect(as(A, `update public.rooms set access_mode = 'maybe' where id = $1`, [roomA])).rejects.toThrow();
  });
  it('can run the newest migration twice', async () => {
    await db.exec(readFileSync(new URL('20261223120000_device_setup_and_security.sql', dir), 'utf8'));
  });

  it('keeps profile preferences private to their owner', async () => {
    await as(A, `update public.profiles set preferences = '{"theme":"light","tour":{"step":3}}' where id = $1`, [A]);
    expect(await as(B, `update public.profiles set preferences = '{}' where id = $1 returning id`, [A])).toEqual([]);
    expect((await as<any>(A, 'select preferences from public.profiles where id = $1', [A]))[0].preferences.tour.step).toBe(3);
  });
});
