import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { presenceAt } from '@echo/shared';
import { AccessHours } from './AccessHours';
import { Icon } from './icons';
import { fmtTime, useBadgeLog } from '../lib/access-log';
import { ok, sb } from '../lib/supabase';
import { useAsync, useWorkspace } from '../lib/workspace';
import type { AlertRule } from '../lib/types';

/** Room panel: when the room may be entered (all its door sensors), who is inside now and the latest badge scans. */
export function RoomAccess({ roomId }: { roomId: string }) {
  const ws = useWorkspace();
  const [open, setOpen] = useState<'hours' | 'people'>('people');
  const deviceIds = useMemo(() => new Set(ws.devices.filter(d => d.room_id === roomId).map(d => d.id)), [ws.devices, roomId]);
  const doors = useMemo(() => ws.sensors.filter(s => s.metric === 'door' && deviceIds.has(s.device_id)), [ws.sensors, deviceIds]);
  const rules = useAsync(async () => {
    if (!doors.length) return new Map<string, AlertRule>();
    const rows = ok(await sb().from('alert_rules').select('*').in('sensor_id', doors.map(d => d.id))) as AlertRule[];
    return new Map(rows.map(r => [r.sensor_id, r]));
  }, [doors.map(d => d.id).join(',')]);
  const log = useBadgeLog({ roomId, limit: 200 });
  const entries = log.data ?? [];
  const { inside, lastEntry } = presenceAt(entries, roomId);

  return (
    <section className="panel">
      <div className="panel-head">
        <h2 className="row"><Icon name="badge" size={16} />Access</h2>
        <div className="seg" role="tablist">
          <button role="tab" aria-selected={open === 'people'} className={open === 'people' ? 'active' : ''} onClick={() => setOpen('people')}>Who's inside</button>
          <button role="tab" aria-selected={open === 'hours'} className={open === 'hours' ? 'active' : ''} onClick={() => setOpen('hours')}>Access hours</button>
        </div>
      </div>
      <div className="panel-body">
        {open === 'hours' ? (
          doors.length === 0 ? <div className="small muted">No door sensor in this room yet. Access hours apply to the room's door sensors.</div>
            : rules.loading && !rules.data ? <div className="small muted">Loading…</div>
            : <AccessHours key={doors.map(d => d.id).join(',')} bare targets={doors.map(s => ({ sensor: s, rule: rules.data?.get(s.id) ?? null }))} canEdit={ws.canEdit} onSaved={rules.reload} />
        ) : (
          <>
            {inside.length ? (
              <div className="chips">{inside.map(p => <span key={p.uid} className="chip ok"><Icon name="user" size={13} />{p.person}<span className="faint"> · {fmtTime(p.at)}</span></span>)}</div>
            ) : <div className="small muted">Nobody inside{lastEntry ? <> · last in: <strong>{lastEntry.person}</strong> {fmtTime(lastEntry.at)}</> : ''}.</div>}
            {entries.length > 0 && (
              <ul className="mini-log">
                {entries.slice(0, 5).map(e => (
                  <li key={e.id}><Icon name={e.direction === 'in' ? 'enter' : e.direction === 'out' ? 'exit' : 'alert'} size={13} />
                    <span className="ellipsis"><strong>{e.person ?? 'Unknown badge'}</strong> {e.direction === 'in' ? 'entered' : e.direction === 'out' ? 'left' : e.direction === 'denied' ? 'was refused' : `(${e.uid})`}</span>
                    <span className="faint">{fmtTime(e.at)}</span></li>
                ))}
              </ul>
            )}
            <Link to="/access" className="small">Full access log</Link>
          </>
        )}
      </div>
    </section>
  );
}
