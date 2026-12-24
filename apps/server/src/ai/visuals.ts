/**
 * Visuals attached to an AI answer: charts of the sensors and a 3D preview of the room the answer is about.
 * They are chosen deterministically from what the model actually looked up (tool calls), the question and the answer,
 * restricted to this workspace's own devices, so a visual can never show data the answer was not based on.
 */
import { db, must } from '../db.ts';
import { sensorType } from '@echo/shared';
import { devicesIndex } from './context.ts';

export type Visual =
  | { type: 'chart'; sensorId: string; deviceId: string; metric: string; hours: number }
  | { type: 'room'; roomId: string; deviceIds: string[] };

const METRIC_WORDS: Record<string, RegExp> = {
  temp: /temp|heat|hot|cold|°c|thermal/i, humidity: /humid|moisture|dry/i, gas: /gas|smoke|mq-?2|air quality/i,
  current: /current|amp|power/i, vibration: /vibrat/i, leak: /leak|water/i, door: /door/i, motion: /motion|movement|presence/i
};
const lower = (s: unknown) => (typeof s === 'string' ? s.toLowerCase() : '');

export async function chooseVisuals(orgId: string, question: string, answer: string, used: { tool: string; args: Record<string, unknown> }[],
  subject?: { scope: 'device' | 'room'; id: string }): Promise<Visual[]> {
  const idx = await devicesIndex(orgId);
  const text = `${question}\n${answer}`.toLowerCase();
  const mentioned = (name: string) => name.length >= 3 && text.includes(name.toLowerCase());

  // Devices the answer is about: subject, tool arguments, names in the question/answer
  const devIds = new Set<string>();
  const roomIds = new Set<string>();
  if (subject?.scope === 'device') devIds.add(subject.id);
  if (subject?.scope === 'room') roomIds.add(subject.id);
  for (const u of used) {
    const dn = lower(u.args.device), rn = lower(u.args.room);
    for (const d of idx.devices) if (dn && (d.name.toLowerCase() === dn || d.slug === dn || d.name.toLowerCase().includes(dn))) devIds.add(d.id);
    for (const r of idx.rooms) if (rn && (r.name.toLowerCase() === rn || r.name.toLowerCase().includes(rn))) roomIds.add(r.id);
  }
  for (const d of idx.devices) if (mentioned(d.name)) devIds.add(d.id);
  for (const r of idx.rooms) if (mentioned(r.name)) roomIds.add(r.id);
  // A single-device workspace: any device question is about it
  if (!devIds.size && idx.devices.length === 1 && (roomIds.size || used.length)) devIds.add(idx.devices[0].id);

  const hoursArg = used.map(u => Number(u.args.hours)).find(h => Number.isFinite(h) && h > 0);
  const hoursText = /(\d+)\s*(h|hour)/.exec(text)?.[1];
  const hours = Math.min(168, Math.max(1, hoursArg ?? (hoursText ? Number(hoursText) : /week/.test(text) ? 168 : /today|24/.test(text) ? 24 : 6)));

  const visuals: Visual[] = [];
  if (devIds.size) {
    const sensors = (must(await db().from('sensors').select('id, device_id, metric, severity, enabled').eq('org_id', orgId).in('device_id', [...devIds]).eq('enabled', true), 'sensors') ?? []) as
      { id: string; device_id: string; metric: string; severity: string }[];
    const explicit = new Set(used.filter(u => u.tool === 'telemetry_series').map(u => `${lower(u.args.metric)}`));
    const wanted = sensors.filter(s => sensorType(s.metric)?.kind !== 'boolean').filter(s =>
      explicit.has(s.metric) || METRIC_WORDS[s.metric]?.test(text) || s.severity !== 'normal');
    // Nothing specific asked: show the device's numeric sensors (a trend question about "the room" etc.)
    const pick = (wanted.length ? wanted : /trend|history|chart|graph|evolv|last|summar|happen|state|status/.test(text) ? sensors.filter(s => sensorType(s.metric)?.kind !== 'boolean') : [])
      .sort((a, b) => (b.severity !== 'normal' ? 1 : 0) - (a.severity !== 'normal' ? 1 : 0)).slice(0, 4);
    for (const s of pick) visuals.push({ type: 'chart', sensorId: s.id, deviceId: s.device_id, metric: s.metric, hours });
    for (const id of devIds) { const r = idx.devices.find(d => d.id === id)?.room_id; if (r) roomIds.add(r); }
  }
  for (const roomId of [...roomIds].slice(0, 1)) {
    visuals.push({ type: 'room', roomId, deviceIds: [...devIds].filter(id => idx.devices.find(d => d.id === id)?.room_id === roomId) });
  }
  return visuals;
}
