import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { sensorType, validateRule } from '@echo/shared';
import { audit, HttpError, requireMember, requireOwned, requireUser } from '../auth.ts';
import { db, must } from '../db.ts';
import { aiConfigured, aiModelStatus, visionProviders, groqChat, type ChatMessage } from '../ai/groq.ts';
import { labelBuckets, runTool, TOOLS } from '../ai/context.ts';
import { chooseVisuals } from '../ai/visuals.ts';
import type { AlertEngine } from '../engine.ts';

const uuid = z.string().uuid();

/**
 * Tool results as few tokens as possible: Groq's free tier allows only a few thousand tokens per minute per model.
 * Lists of similar objects become a table (keys written once), timestamps lose seconds, and the text is capped.
 */
export function compactForModel(value: unknown, maxChars = 9000): string {
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return iso.test(v) ? new Date(v).toISOString().slice(0, 16).replace('T', ' ') + 'Z' : v;
    if (Array.isArray(v)) {
      const items = v.map(walk);
      const objs = items.every(x => x && typeof x === 'object' && !Array.isArray(x));
      if (objs && items.length >= 3) {
        const columns = [...new Set(items.flatMap(x => Object.keys(x as object)))];
        return { columns, rows: items.map(x => columns.map(c => (x as Record<string, unknown>)[c] ?? null)) };
      }
      return items;
    }
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  const text = JSON.stringify(walk(value));
  return text.length > maxChars ? `${text.slice(0, maxChars)}… [truncated: ask a narrower question for the rest]` : text;
}

export const SYSTEM = `You are the monitoring analyst inside Echo Chamber, an IoT infrastructure monitoring platform.
You answer questions about ONE workspace's rooms, devices, sensors, telemetry, incidents and events.

Rules:
- Get facts ONLY from the tools. Never invent readings, devices, times or incidents. If data is missing or empty, say so.
- Label clearly: "Measured:" for values from the tools, "Hypothesis:" for possible causes, "Suggested check:" for investigation steps.
- You cannot perform actions (you cannot change thresholds, acknowledge incidents, reboot devices). Never claim you did.
- Gas values marked calibrated=false are raw % of ADC range, NOT ppm. Never convert them to ppm.
- Safety alerts come from the deterministic threshold engine; you explain them, you don't decide them.
- Times are UTC (ISO 8601). Be concise: short paragraphs or bullet lists, cite device names and numbers.`;

export function aiRoutes(app: FastifyInstance, engine: AlertEngine) {
  const aiLimit = { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };

  app.get('/api/ai/status', async () => ({ configured: aiConfigured(), photoProviders: visionProviders(), ...(aiConfigured() ? aiModelStatus() : {}) }));

  app.post('/api/ai/chat', aiLimit, async req => {
    const user = await requireUser(req);
    const body = z.object({ orgId: uuid, conversationId: uuid.optional(), message: z.string().trim().min(1).max(2000),
      subject: z.object({ scope: z.enum(['device', 'room']), id: uuid }).optional() }).parse(req.body);
    await requireMember(user.id, body.orgId);
    if (body.subject) {
      const owned = must(await db().from(body.subject.scope === 'device' ? 'devices' : 'rooms').select('id').eq('id', body.subject.id).eq('org_id', body.orgId).maybeSingle(), 'subject');
      if (!owned) throw new HttpError(404, 'Not found', 'not_found');
    }
    const conversationId = body.conversationId ?? randomUUID();

    // Prior turns: same org AND same user only (no cross-account or cross-user context).
    const history = body.conversationId ? (must(await db().from('ai_analyses').select('question, answer')
      .eq('org_id', body.orgId).eq('created_by', user.id).eq('conversation_id', conversationId)
      .order('created_at', { ascending: false }).limit(6), 'history') ?? []).reverse() : [];

    const messages: ChatMessage[] = [{ role: 'system', content: `${SYSTEM}\nCurrent time: ${new Date().toISOString()}` }];
    if (body.subject) messages.push({ role: 'system', content: `This conversation is about the ${body.subject.scope} with id ${body.subject.id}. Use that id when calling tools that filter by ${body.subject.scope}.` });
    for (const h of history as { question: string; answer: string }[]) {
      messages.push({ role: 'user', content: h.question }, { role: 'assistant', content: h.answer });
    }
    messages.push({ role: 'user', content: body.message });

    const used: { tool: string; args: Record<string, unknown> }[] = [];
    let answer = '';
    let model = '';
    for (let round = 0; round < 5; round++) {
      const res = await groqChat(messages, { tools: TOOLS });
      model = res.model;
      const msg = res.message;
      if (!msg.tool_calls?.length) { answer = (msg.content ?? '').trim(); break; }
      messages.push({ role: 'assistant', content: msg.content ?? null, tool_calls: msg.tool_calls });
      for (const call of msg.tool_calls.slice(0, 6)) {
        let args: Record<string, unknown> = {};
        try { args = JSON.parse(call.function.arguments || '{}'); } catch { /* invalid args → empty */ }
        used.push({ tool: call.function.name, args });
        let result: unknown;
        try { result = await runTool(body.orgId, call.function.name, args); } catch (err) { result = { error: (err as Error).message }; }
        messages.push({ role: 'tool', tool_call_id: call.id, content: compactForModel(result) });
      }
    }
    if (!answer) throw new HttpError(503, 'The AI did not produce an answer. Try rephrasing the question.', 'ai_failed');
    // Charts and a 3D room preview to go with the answer (never fatal: the text answer is what matters)
    const visuals = await chooseVisuals(body.orgId, body.message, answer, used, body.subject).catch(() => []);

    const row = must(await db().from('ai_analyses').insert({
      org_id: body.orgId, scope: body.subject?.scope ?? 'chat', subject_id: body.subject?.id ?? null, conversation_id: conversationId, question: body.message, answer, model,
      context: { tools: used, visuals }, created_by: user.id
    }).select('id, conversation_id, question, answer, model, context, created_at').single(), 'save analysis');
    return row;
  });

  app.post('/api/incidents/:id/explain', aiLimit, async req => {
    const user = await requireUser(req);
    const inc = await requireOwned<any>(user.id, 'incidents', (req.params as { id: string }).id);
    const [device, sensor, rule, events] = await Promise.all([
      inc.device_id ? db().from('devices').select('name, connection, last_seen_at, room_id').eq('id', inc.device_id).maybeSingle() : null,
      inc.sensor_id ? db().from('sensors').select('id, metric, last_value, last_at').eq('id', inc.sensor_id).maybeSingle() : null,
      inc.sensor_id ? db().from('alert_rules').select('warn_high, crit_high, warn_low, crit_low, hysteresis, max_delta_per_min, cooldown_s').eq('sensor_id', inc.sensor_id).maybeSingle() : null,
      inc.device_id ? db().from('device_events').select('type, severity, message, occurred_at').eq('device_id', inc.device_id)
        .gte('occurred_at', new Date(Date.parse(inc.opened_at) - 6 * 3600_000).toISOString()).order('occurred_at', { ascending: false }).limit(30) : null
    ]);
    let series: unknown[] = [];
    if (sensor?.data) {
      const from = new Date(Date.parse(inc.opened_at) - 6 * 3600_000).toISOString();
      const to = new Date(Math.min(Date.now(), Date.parse(inc.resolved_at ?? inc.last_seen_at) + 3600_000)).toISOString();
      series = labelBuckets(must(await db().rpc('telemetry_series', { p_sensor: sensor.data.id, p_from: from, p_to: to, p_buckets: 40 }), 'series') ?? [], from, to, 40);
    }
    const ctx = {
      incident: { title: inc.title, detail: inc.detail, kind: inc.kind, severity: inc.severity, peak_severity: inc.peak_severity, status: inc.status,
        opened_at: inc.opened_at, last_seen_at: inc.last_seen_at, condition_cleared_at: inc.condition_cleared_at, resolved_at: inc.resolved_at,
        first_value: inc.first_value, peak_value: inc.peak_value, last_value: inc.last_value, occurrences: inc.occurrences },
      device: device?.data ?? null,
      sensor: sensor?.data ? { metric: sensor.data.metric, unit: sensorType(sensor.data.metric)?.unit, calibrated: sensorType(sensor.data.metric)?.calibrated, latest: sensor.data.last_value, latest_at: sensor.data.last_at } : null,
      thresholds: rule?.data ?? null,
      recent_events: events?.data ?? [],
      telemetry_buckets: series,
      telemetry_note: 'Each bucket aggregates the samples between its start and end; the samples may lie anywhere inside that window. Do not read a bucket start as the time of a reading.'
    };
    const res = await groqChat([
      { role: 'system', content: SYSTEM },
      { role: 'user', content: `Explain this incident for an on-call engineer: why it fired (cite the threshold and measured values), how values evolved, whether the condition is ongoing, likely causes (as hypotheses), and concrete investigation steps.\n\nDATA:\n${JSON.stringify(ctx)}` }
    ], { maxTokens: 900 });
    const answer = (res.message.content ?? '').trim();
    if (!answer) throw new HttpError(503, 'The AI returned an empty explanation.', 'ai_failed');
    must(await db().from('incidents').update({ ai_summary: answer }).eq('id', inc.id), 'save summary');
    const row = must(await db().from('ai_analyses').insert({ org_id: inc.org_id, scope: 'incident', subject_id: inc.id, question: 'Explain incident', answer, model: res.model, context: { sources: Object.keys(ctx) }, created_by: user.id }).select('*').single(), 'save');
    return row;
  });

  // AI proposes thresholds from history. They are stored as PENDING and never applied automatically.
  app.post('/api/sensors/:id/suggest-thresholds', aiLimit, async req => {
    const user = await requireUser(req);
    const sensor = await requireOwned<any>(user.id, 'sensors', (req.params as { id: string }).id, 'id, org_id, device_id, metric', true);
    const t = sensorType(sensor.metric);
    if (!t || t.kind === 'boolean') throw new HttpError(400, 'Threshold suggestions are only available for numeric sensors.');
    const now = Date.now();
    const stats = (must(await db().rpc('sensor_stats', { p_org: sensor.org_id, p_from: new Date(now - 7 * 86400_000).toISOString(), p_to: new Date(now).toISOString() }), 'stats') ?? [])
      .find((r: any) => r.sensor_id === sensor.id);
    if (!stats || stats.samples < 30) throw new HttpError(409, 'Not enough history yet (need at least 30 readings in the last 7 days).');
    const current = must(await db().from('alert_rules').select('warn_high, crit_high, warn_low, crit_low, hysteresis').eq('sensor_id', sensor.id).maybeSingle(), 'rule');
    const res = await groqChat([
      { role: 'system', content: `${SYSTEM}\nRespond ONLY with JSON: {"warn_high":number|null,"crit_high":number|null,"warn_low":number|null,"crit_low":number|null,"hysteresis":number,"rationale":string}` },
      { role: 'user', content: `Propose alert thresholds for a ${t.label} sensor (unit ${t.unit || 'none'}, calibrated=${t.calibrated}). Base them on the observed 7-day statistics and typical safe operating limits for server rooms. Current rule: ${JSON.stringify(current)}. Statistics: ${JSON.stringify(stats)}.` }
    ], { json: true, maxTokens: 2000, reasoning: 'low' });
    let parsed: any;
    try { parsed = JSON.parse(res.message.content ?? ''); } catch { throw new HttpError(503, 'The AI returned an invalid suggestion.', 'ai_failed'); }
    const num = z.number().finite().nullable().catch(null);
    const proposed = { warn_high: num.parse(parsed.warn_high), crit_high: num.parse(parsed.crit_high), warn_low: num.parse(parsed.warn_low), crit_low: num.parse(parsed.crit_low), hysteresis: Math.max(0, Number(parsed.hysteresis) || 0) };
    const invalid = validateRule({ ...proposed, bool_severity: null });
    if (invalid) throw new HttpError(503, `The AI suggestion was inconsistent (${invalid}). Try again.`, 'ai_failed');
    const row = must(await db().from('threshold_suggestions').insert({ org_id: sensor.org_id, sensor_id: sensor.id, proposed, rationale: String(parsed.rationale ?? '').slice(0, 1500) }).select('*').single(), 'save suggestion');
    await audit(sensor.org_id, user.id, 'threshold_suggested', 'sensor', sensor.id, { proposed, model: res.model });
    return row;
  });

  app.post('/api/suggestions/:id/decide', async req => {
    const user = await requireUser(req);
    const s = await requireOwned<any>(user.id, 'threshold_suggestions', (req.params as { id: string }).id, '*', true);
    const { approve } = z.object({ approve: z.boolean() }).parse(req.body);
    if (s.status !== 'pending') throw new HttpError(409, 'This suggestion was already decided.');
    if (approve) {
      must(await db().from('alert_rules').upsert({ org_id: s.org_id, sensor_id: s.sensor_id, ...s.proposed, enabled: true, updated_by: user.id }, { onConflict: 'sensor_id' }), 'apply rule');
      engine.invalidateRules(s.org_id);
    }
    const row = must(await db().from('threshold_suggestions').update({ status: approve ? 'approved' : 'rejected', decided_by: user.id, decided_at: new Date().toISOString() }).eq('id', s.id).select('*').single(), 'decide');
    await audit(s.org_id, user.id, approve ? 'threshold_suggestion_approved' : 'threshold_suggestion_rejected', 'sensor', s.sensor_id, { proposed: s.proposed });
    return row;
  });

  // Lets the UI apply rule edits immediately instead of waiting for the engine's cache TTL.
  app.post('/api/orgs/:orgId/rules/refresh', async req => {
    const user = await requireUser(req);
    const orgId = uuid.parse((req.params as { orgId: string }).orgId);
    await requireMember(user.id, orgId);
    engine.invalidateRules(orgId);
    return { ok: true };
  });

  app.post('/api/orgs/:orgId/reports', aiLimit, async req => {
    const user = await requireUser(req);
    const orgId = uuid.parse((req.params as { orgId: string }).orgId);
    await requireMember(user.id, orgId, true);
    const body = z.object({ kind: z.enum(['daily', 'weekly', 'custom']), from: z.string().datetime().optional(), to: z.string().datetime().optional(), narrative: z.boolean().default(true) }).parse(req.body);
    const to = body.to ? Date.parse(body.to) : Date.now();
    const from = body.from ? Date.parse(body.from) : to - (body.kind === 'weekly' ? 7 : 1) * 86400_000;
    if (!(to - from >= 3600_000) || to - from > 30 * 86400_000) throw new HttpError(400, 'Report period must be between 1 hour and 30 days.');
    const hours = (to - from) / 3600_000;

    const [overview, sensors, incidents, events] = await Promise.all([
      runTool(orgId, 'infrastructure_overview', {}),
      runTool(orgId, 'sensor_statistics', { hours, end: new Date(to).toISOString() }),
      db().from('incidents').select('title, kind, severity, peak_severity, status, opened_at, resolved_at, device_id').eq('org_id', orgId)
        .lte('opened_at', new Date(to).toISOString()).or(`resolved_at.is.null,resolved_at.gte.${new Date(from).toISOString()}`).limit(200),
      db().from('device_events').select('type, severity').eq('org_id', orgId).gte('occurred_at', new Date(from).toISOString()).lte('occurred_at', new Date(to).toISOString()).limit(5000)
    ]);
    const incList = must(incidents, 'incidents') ?? [];
    const evList = must(events, 'events') ?? [];
    const evCounts: Record<string, number> = {};
    for (const e of evList as any[]) evCounts[e.type] = (evCounts[e.type] ?? 0) + 1;
    const data = {
      period: { from: new Date(from).toISOString(), to: new Date(to).toISOString(), hours: Math.round(hours * 10) / 10 },
      overview,
      incidents: {
        total: incList.length,
        critical: incList.filter((i: any) => i.peak_severity === 'critical').length,
        warning: incList.filter((i: any) => i.peak_severity === 'warning').length,
        unresolved: incList.filter((i: any) => i.status !== 'resolved').length,
        items: incList.slice(0, 50)
      },
      events: evCounts,
      sensors: sensors as { window: unknown; sensors: unknown[] }
    };
    let narrative: string | null = null;
    let model: string | null = null;
    let narrativeError: string | null = null;
    if (body.narrative && aiConfigured()) {
      try {
        const res = await groqChat([{ role: 'system', content: SYSTEM }, { role: 'user', content: `Write an operations report (markdown, under 400 words) for this period with sections: Summary, Incidents, Sensor behaviour, Recommendations. Use only this data:\n${JSON.stringify(data).slice(0, 40_000)}` }], { maxTokens: 1100 });
        narrative = (res.message.content ?? '').trim() || null;
        model = res.model;
      } catch (err) {
        narrativeError = (err as Error).message; // report is still saved with its measured data
      }
    }
    const title = `${body.kind[0].toUpperCase()}${body.kind.slice(1)} report · ${new Date(from).toISOString().slice(0, 16).replace('T', ' ')} → ${new Date(to).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
    const row = must(await db().from('reports').insert({ org_id: orgId, title, kind: body.kind, period_start: new Date(from).toISOString(), period_end: new Date(to).toISOString(), data, narrative, model, created_by: user.id }).select('*').single(), 'save report');
    await audit(orgId, user.id, 'report_generated', 'report', row.id, { kind: body.kind });
    return { ...row, narrativeError };
  });
}
