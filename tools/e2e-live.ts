/**
 * Live end-to-end test against the configured Supabase project and a running API (npm run dev).
 * Creates two throwaway confirmed test users (A and B), exercises the full path as real clients, and prints PASS/FAIL.
 * Test users, workspaces and data are removed at the end unless --keep is given.
 *
 *   node --env-file=.env --import tsx tools/e2e-live.ts [--keep]
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const URL_ = process.env.SUPABASE_URL!;
const PUB = process.env.SUPABASE_PUBLISHABLE_KEY!;
const SECRET = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const API = process.env.E2E_API ?? `http://127.0.0.1:${process.env.API_PORT ?? 8787}`;
const keep = process.argv.includes('--keep');
const admin = createClient(URL_, SECRET, { auth: { persistSession: false } });
const tag = randomBytes(3).toString('hex');
let failures = 0;
const check = (name: string, ok: boolean, info = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? `  (${info})` : ''}`); };
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

interface User { id: string; client: SupabaseClient; token: string }
async function makeUser(label: string): Promise<User> {
  const email = `echo-e2e-${label}-${tag}@example.com`;
  const password = randomBytes(18).toString('base64url');
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `E2E ${label}` } });
  if (error) throw new Error(`create user ${label}: ${error.message}`);
  const client = createClient(URL_, PUB, { auth: { persistSession: false } });
  const s = await client.auth.signInWithPassword({ email, password });
  if (s.error) throw new Error(`sign in ${label}: ${s.error.message}`);
  return { id: data.user.id, client, token: s.data.session!.access_token };
}
async function api(u: User, path: string, body?: unknown, method = body ? 'POST' : 'GET') {
  const r = await fetch(API + path, { method, headers: { Authorization: `Bearer ${u.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json };
}
function runSim(args: string[]): Promise<string> {
  return new Promise(resolve => {
    const p = spawn(process.execPath, ['--import', 'tsx', 'tools/device-sim.ts', ...args]);
    let out = '';
    p.stdout.on('data', d => (out += d)); p.stderr.on('data', d => (out += d));
    p.on('exit', () => resolve(out));
  });
}

const users: User[] = [];
const live = new AbortController();
const dir = mkdtempSync(join(tmpdir(), 'echo-e2e-'));
try {
  const A = await makeUser('a'); users.push(A);
  const B = await makeUser('b'); users.push(B);
  check('test users created and signed in', true);
  if ((await (await fetch(`${API}/api/public-config`)).json()).onDemand) { // online version: it listens while a window is open
    const res = await fetch(`${API}/api/live`, { headers: { Authorization: `Bearer ${A.token}` }, signal: live.signal });
    const reader = res.body!.getReader(), until = Date.now() + 40_000;
    let state = '';
    while (!state.includes('listening') && Date.now() < until) { const r = await reader.read(); if (r.done) break; state = new TextDecoder().decode(r.value); }
    void (async () => { while (!(await reader.read()).done); })().catch(() => {});
    check('online server listens while the app is open', state.includes('listening'), state.trim());
  }

  const prof = await A.client.from('profiles').select('id, full_name').single();
  check('profile created by trigger', prof.data?.full_name === 'E2E a', prof.error?.message);

  const orgA = (await A.client.rpc('create_organization', { p_name: 'E2E Lab A', p_slug: `e2e-a-${tag}` }));
  const orgB = (await B.client.rpc('create_organization', { p_name: 'E2E Lab B', p_slug: `e2e-b-${tag}` }));
  const orgAId = orgA.data?.id ?? orgA.data, orgBId = orgB.data?.id ?? orgB.data;
  check('workspaces created via RPC', !!orgAId && !!orgBId, orgA.error?.message ?? orgB.error?.message);
  const dup = await B.client.rpc('create_organization', { p_name: 'x', p_slug: `e2e-a-${tag}` });
  check('workspace slug must be unique', !!dup.error);

  const site = await A.client.from('sites').insert({ org_id: orgAId, name: 'HQ' }).select().single();
  const room = await A.client.from('rooms').insert({ org_id: orgAId, site_id: site.data?.id, name: 'Server Room', slug: 'server-room', width_m: 6, depth_m: 4, height_m: 3 }).select().single();
  check('site and room created (RLS insert)', !!room.data, room.error?.message ?? site.error?.message);
  const rack = await A.client.from('room_objects').insert({ org_id: orgAId, room_id: room.data.id, kind: 'rack', label: 'R1', x: 1, z: 1 }).select().single();
  check('3D room object persisted', !!rack.data, rack.error?.message);

  const reg = await api(A, `/api/orgs/${orgAId}/devices`, { name: 'Node 1', roomId: room.data.id, metrics: ['temp', 'humidity', 'door', 'motion'], offlineAfterS: 60 });
  check('device registered via API', reg.status === 201 && !!reg.json?.secret, `status ${reg.status} ${reg.json?.error ?? ''}`);
  const device = reg.json.device;
  check('hierarchical topic', device.topic_base === `echo/e2e-a-${tag}/server-room/node-1`, device.topic_base);
  const creds = await A.client.from('device_credentials').select('*');
  check('device secret hash hidden from clients', !!creds.error || (creds.data ?? []).length === 0);

  const sensors = (await A.client.from('sensors').select('id, metric').eq('device_id', device.id)).data ?? [];
  const tempSensor = sensors.find(s => s.metric === 'temp');
  const rule = await A.client.from('alert_rules').insert({ org_id: orgAId, sensor_id: tempSensor!.id, warn_high: 28, crit_high: 32, hysteresis: 0.5, cooldown_s: 60 }).select().single();
  check('alert rule created (RLS)', !!rule.data, rule.error?.message);
  await api(A, `/api/orgs/${orgAId}/rules/refresh`, {});

  const realtime: string[] = [];
  const ch = A.client.channel('e2e').on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'telemetry', filter: `org_id=eq.${orgAId}` }, () => realtime.push('t')).subscribe();
  await wait(2500);

  writeFileSync(join(dir, 'echo_config.h'), reg.json.configHeader);
  console.log('      running simulator (overheat scenario, ~22 s)…');
  const out = await runSim(['--config', join(dir, 'echo_config.h'), '--interval', '1', '--duration', '22', '--scenario', 'overheat']);
  check('simulator connected with generated config', out.includes('connected'), out.split('\n').find(l => /error|rejected/i.test(l)));
  await wait(2500);

  const tel = await A.client.from('telemetry').select('id', { count: 'exact', head: true }).eq('device_id', device.id);
  check('telemetry stored', (tel.count ?? 0) >= 40, `${tel.count} rows`);
  check('realtime delivered telemetry', realtime.length > 0, `${realtime.length} events`);
  const dev = (await A.client.from('devices').select('connection, health, last_seen_at').eq('id', device.id).single()).data;
  check('device status updated', dev?.connection === 'offline' || dev?.connection === 'online', JSON.stringify(dev));
  const inc = (await A.client.from('incidents').select('*').eq('device_id', device.id)).data ?? [];
  const tempInc = inc.find(i => i.sensor_id === tempSensor!.id);
  check('threshold incident opened', !!tempInc, `${inc.length} incidents`);
  check('incident escalated to critical, deduplicated', tempInc?.peak_severity === 'critical' && inc.filter(i => i.sensor_id === tempSensor!.id).length === 1, `${tempInc?.peak_severity}`);
  const ev = (await A.client.from('device_events').select('type').eq('device_id', device.id)).data?.map(e => e.type) ?? [];
  // the built-in broker sees the MQTT session open (mqtt_connected); with an external broker (HiveMQ) the first data marks it 'online'
  check('device events recorded', (ev.includes('mqtt_connected') || ev.includes('online')) && ev.includes('boot'), ev.join(','));

  if (tempInc) {
    const ack = await A.client.from('incidents').update({ status: 'acknowledged' }).eq('id', tempInc.id).select().single();
    check('incident acknowledged (RLS + guard)', ack.data?.status === 'acknowledged' && ack.data?.acknowledged_by === A.id, ack.error?.message);
    const tamper = await A.client.from('incidents').update({ severity: 'normal' }).eq('id', tempInc.id).select();
    check('incident severity cannot be tampered', !!tamper.error);
  }

  // ---- isolation
  const bDevices = await B.client.from('devices').select('id').eq('org_id', orgAId);
  const bTel = await B.client.from('telemetry').select('id').eq('device_id', device.id);
  const bInc = await B.client.from('incidents').select('id').eq('org_id', orgAId);
  check('B cannot read A devices/telemetry/incidents', (bDevices.data ?? []).length === 0 && (bTel.data ?? []).length === 0 && (bInc.data ?? []).length === 0);
  const bCfg = await api(B, `/api/devices/${device.id}/config`);
  check('B cannot fetch A device config via API', bCfg.status === 404, `status ${bCfg.status}`);
  const bReg = await api(B, `/api/orgs/${orgAId}/devices`, { name: 'evil', metrics: [] });
  check('B cannot register devices in A workspace', bReg.status === 404, `status ${bReg.status}`);
  const bChat = await api(B, '/api/ai/chat', { orgId: orgAId, message: 'list devices' });
  check('B cannot query AI about A workspace', bChat.status === 404, `status ${bChat.status}`);
  const bUpd = await B.client.from('rooms').update({ name: 'pwned' }).eq('id', room.data.id).select();
  check('B cannot modify A rooms', (bUpd.data ?? []).length === 0);

  // ---- AI (only if configured)
  const ai = (await (await fetch(`${API}/api/ai/status`, { headers: { Authorization: `Bearer ${A.token}` } })).json()).configured;
  if (ai) {
    console.log('      asking the AI assistant…');
    const chat = await api(A, '/api/ai/chat', { orgId: orgAId, message: 'Which device has an active incident and what are its latest temperature readings?' });
    check('AI chat answered with workspace tools', chat.status === 200 && (chat.json?.answer ?? '').length > 20 && (chat.json?.context?.tools ?? []).length > 0,
      chat.status === 200 ? `tools: ${(chat.json.context.tools as any[]).map(t => t.tool).join(',')}` : `status ${chat.status} ${chat.json?.error ?? ''}`);
    if (chat.status === 200) console.log(`      answer: ${String(chat.json.answer).replace(/\s+/g, ' ').slice(0, 300)}…`);
    // Questions that tempt the model to send null for optional tool parameters (regression: Groq tool_use_failed)
    for (const q of ['List all my devices and their status.', 'How stable were all sensors over the last 24 hours?', 'Show recent device events for every device.']) {
      const r = await api(A, '/api/ai/chat', { orgId: orgAId, message: q });
      check(`AI: "${q}"`, r.status === 200, r.status === 200 ? `tools: ${(r.json.context.tools as any[]).map(t => t.tool).join(',')}` : `status ${r.status} ${r.json?.error ?? ''}`);
    }
    if (tempInc) {
      const ex = await api(A, `/api/incidents/${tempInc.id}/explain`, {});
      check('AI incident explanation', ex.status === 200 && (ex.json?.answer ?? '').length > 20, `status ${ex.status} ${ex.json?.error ?? ''}`);
    }
    const bHist = await B.client.from('ai_analyses').select('id');
    check('B sees none of A AI analyses', (bHist.data ?? []).length === 0);
  } else console.log('SKIP  AI (GROQ_API_KEY not set)');

  const rep = await api(A, `/api/orgs/${orgAId}/reports`, { kind: 'daily', narrative: false });
  check('report generated', rep.status === 200 && rep.json?.data?.sensors?.sensors?.length > 0, `status ${rep.status} ${rep.json?.error ?? ''}`);
  const act = await A.client.from('activity_log').select('action');
  check('activity log written', (act.data ?? []).some(a => a.action === 'device_created'), (act.data ?? []).map(a => a.action).slice(0, 8).join(','));

  void A.client.removeChannel(ch);
} catch (err) {
  failures++;
  console.log(`FAIL  unexpected error: ${(err as Error).message}`);
} finally {
  live.abort();
  rmSync(dir, { recursive: true, force: true });
  if (!keep) {
    for (const u of users) {
      const orgs = (await admin.from('organization_members').select('org_id').eq('user_id', u.id)).data ?? [];
      for (const o of orgs) await admin.from('organizations').delete().eq('id', o.org_id);
      await admin.auth.admin.deleteUser(u.id);
    }
    console.log('      cleaned up test users and workspaces');
  }
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nALL CHECKS PASSED');
  process.exit(failures ? 1 : 0);
}
