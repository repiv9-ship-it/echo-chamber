import { Link } from 'react-router-dom';
import { ok, sb } from '../lib/supabase';
import { useAsync, useWorkspace } from '../lib/workspace';
import { formatValue, metricLabel } from '../lib/format';
import type { AlertRule } from '../lib/types';
import { SensorChart } from './SensorChart';
import { RoomPreview } from './RoomPreview';
import { Icon } from './icons';

export type Visual =
  | { type: 'chart'; sensorId: string; deviceId: string; metric: string; hours: number }
  | { type: 'room'; roomId: string; deviceIds: string[] };

/** Charts and a live 3D room preview attached to an AI answer (chosen by the server from the data the answer used). */
export function AiVisuals({ visuals, compact = false }: { visuals: Visual[] | undefined; compact?: boolean }) {
  const ws = useWorkspace();
  const charts = (visuals ?? []).filter((v): v is Extract<Visual, { type: 'chart' }> => v.type === 'chart' && ws.sensors.some(s => s.id === v.sensorId)).slice(0, compact ? 2 : 4);
  const room = (visuals ?? []).find((v): v is Extract<Visual, { type: 'room' }> => v.type === 'room' && ws.rooms.some(r => r.id === v.roomId));
  const ids = charts.map(c => c.sensorId).join(',');
  const rules = useAsync(async () => {
    if (!ids) return new Map<string, AlertRule>();
    const rows = ok(await sb().from('alert_rules').select('*').in('sensor_id', ids.split(','))) as AlertRule[];
    return new Map(rows.map(r => [r.sensor_id, r]));
  }, [ids]);
  if (!charts.length && !room) return null;
  return (
    <div className={`ai-visuals ${compact ? 'compact' : ''}`}>
      {room && (
        <div className="ai-visual">
          <div className="row between small"><strong className="row"><Icon name="cube" size={14} />{ws.rooms.find(r => r.id === room.roomId)?.name}, live 3D</strong>
            <Link to={`/rooms/${room.roomId}`}>Open room</Link></div>
          <RoomPreview roomId={room.roomId} focusDeviceId={room.deviceIds[0] ?? null} height={compact ? 170 : 260} />
          <div className="faint small">Red / amber boxes = equipment next to a sensor in alert · doors open when their sensor reads open.</div>
        </div>
      )}
      {charts.length > 0 && (
        <div className="ai-charts">
          {charts.map(c => {
            const s = ws.sensors.find(x => x.id === c.sensorId)!;
            const d = ws.devices.find(x => x.id === c.deviceId);
            return (
              <div key={c.sensorId} className="ai-visual">
                <div className="row between small"><strong>{d?.name} · {metricLabel(c.metric)}</strong><span className="faint">last {c.hours >= 48 ? `${Math.round(c.hours / 24)} days` : `${c.hours} h`} · now {formatValue(s.metric, s.last_value)}</span></div>
                <SensorChart sensor={s} rangeMs={c.hours * 3600_000} rule={rules.data?.get(s.id) ?? null} height={compact ? 120 : 170} />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
