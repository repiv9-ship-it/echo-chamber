import { useEffect, useState } from 'react';
import { buildActuators, partById, type BuildPart } from '@echo/shared';
import { api } from '../lib/api';
import { ok, sb } from '../lib/supabase';
import { useAsync, useWorkspace } from '../lib/workspace';
import type { Device } from '../lib/types';
import { Icon } from './icons';
import { Panel, toastError } from './ui';

/** Switches the relay, light and buzzer of a device. The state changes only when the device itself confirms it. */
export function Outputs({ device }: { device: Device }) {
  const ws = useWorkspace();
  const cfg = useAsync(async () => (ok(await sb().from('device_configs').select('parts').eq('device_id', device.id).maybeSingle()) as { parts: BuildPart[] } | null), [device.id]);
  const [sent, setSent] = useState<Record<string, { id: string; at: number }>>({}), [, tick] = useState(0);
  const outs = buildActuators(cfg.data?.parts ?? []);
  const mine = ws.recentEvents.filter(e => e.device_id === device.id && /^command_(done|failed)$/.test(e.type));
  const waiting = Object.values(sent).some(s => !mine.some(e => e.data?.command === s.id) && Date.now() - s.at < 11_000);
  useEffect(() => { if (!waiting) return; const t = setInterval(() => tick(n => n + 1), 1000); return () => clearInterval(t); }, [waiting]);
  if (!outs.length) return null;
  async function send(output: string, on: boolean) {
    try { const { id } = await api<{ id: string }>(`/api/devices/${device.id}/commands`, { body: { output, on } }); setSent(s => ({ ...s, [output]: { id, at: Date.now() } })); } catch (e) { toastError(e); }
  }
  return (
    <Panel title="Outputs" sub="switched on the device itself" flush>
      <ul className="list">{outs.map(o => {
        const last = mine.find(e => e.data?.output === o && e.type === 'command_done'), s = sent[o], answer = s && mine.find(e => e.data?.command === s.id);
        const pending = s && !answer && Date.now() - s.at < 10_000;
        return <li key={o}><Icon name="power" size={17} /><div style={{ flex: 1 }}><strong style={{ fontWeight: 500 }}>{partById(o)!.name}</strong>
          <div className="faint small">{pending ? 'Waiting for the device to confirm…' : answer?.type === 'command_failed' ? 'The device could not do it.' : s && !answer ? 'No confirmation from the device. It may not have received the command.' : last ? `Confirmed ${last.data.on ? 'on' : 'off'}` : 'State unknown until you switch it'}</div></div>
          {ws.canEdit && <div className="seg"><button disabled={device.connection !== 'online' || pending} className={last?.data.on === true ? 'active' : ''} onClick={() => send(o, true)}>On</button><button disabled={device.connection !== 'online' || pending} className={last?.data.on === false ? 'active' : ''} onClick={() => send(o, false)}>Off</button></div>}</li>;
      })}</ul>
      {device.connection !== 'online' && <div className="faint small" style={{ padding: '0 16px 12px' }}>The device is offline, so its outputs cannot be switched.</div>}
    </Panel>
  );
}
