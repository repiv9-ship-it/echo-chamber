import { useState } from 'react';
import { DEFAULT_SCHEDULE, describeSchedule, parseSchedule, withinSchedule, type AccessSchedule } from '@echo/shared';
import { ok, sb } from '../lib/supabase';
import { api } from '../lib/api';
import type { AlertRule, Sensor } from '../lib/types';
import { toast, toastError } from './ui';
import { Icon } from './icons';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const localTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

export interface DoorTarget { sensor: Sensor; rule: AlertRule | null }

/**
 * Access hours for one or more door sensors (a whole room uses every door in it): opening a door outside them raises
 * an alert, evaluated on the server. With several doors the first stored schedule is shown and saving applies to all.
 */
export function AccessHours({ targets, canEdit, onSaved, bare = false }: { targets: DoorTarget[]; canEdit: boolean; onSaved: () => void; bare?: boolean }) {
  const stored = targets.map(t => parseSchedule(t.rule?.notify?.schedule)).find(Boolean) ?? null;
  const mixed = targets.length > 1 && new Set(targets.map(t => JSON.stringify(parseSchedule(t.rule?.notify?.schedule)))).size > 1;
  const [s, setS] = useState<AccessSchedule>(stored ?? { ...DEFAULT_SCHEDULE, tz: localTz() });
  const [busy, setBusy] = useState(false);
  const dirty = mixed || JSON.stringify(s) !== JSON.stringify(stored ?? { ...DEFAULT_SCHEDULE, tz: localTz() });
  const nowInside = withinSchedule(s, new Date());

  async function save() {
    setBusy(true);
    try {
      for (const { sensor, rule } of targets) {
        const notify = { ...(rule?.notify ?? { in_app: true }), schedule: s };
        ok(await sb().from('alert_rules').upsert({ org_id: sensor.org_id, sensor_id: sensor.id, notify, ...(rule ? {} : { enabled: true }) }, { onConflict: 'sensor_id' }).select('id').single());
      }
      await api(`/api/orgs/${targets[0].sensor.org_id}/rules/refresh`, { method: 'POST' }).catch(() => {});
      const doors = targets.length > 1 ? `all ${targets.length} doors are` : 'the door is';
      toast(s.enabled ? `Access hours saved: ${doors} now watched outside them` : 'Access hours turned off', 'success');
      onSaved();
    } catch (e) { toastError(e); } finally { setBusy(false); }
  }

  return (
    <div className={bare ? 'access-hours bare' : 'access-hours'}>
      <div className="row between wrap">
        {!bare && <strong className="row"><Icon name="clock" size={15} />Access hours</strong>}
        <label className="check small"><input type="checkbox" checked={s.enabled} disabled={!canEdit} onChange={e => setS(p => ({ ...p, enabled: e.target.checked }))} />Alert when opened outside these hours</label>
      </div>
      <div className="day-picker" role="group" aria-label="Days the room is accessible">
        {DAYS.map((d, i) => (
          <button key={d} type="button" disabled={!canEdit} className={s.days.includes(i) ? 'on' : ''} aria-pressed={s.days.includes(i)}
            onClick={() => setS(p => ({ ...p, days: p.days.includes(i) ? p.days.filter(x => x !== i) : [...p.days, i].sort() }))}>{d}</button>
        ))}
      </div>
      <div className="form-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))' }}>
        <label className="field"><span>From</span><input className="input" type="time" value={s.start} disabled={!canEdit} onChange={e => setS(p => ({ ...p, start: e.target.value }))} /></label>
        <label className="field"><span>Until</span><input className="input" type="time" value={s.end} disabled={!canEdit} onChange={e => setS(p => ({ ...p, end: e.target.value }))} /></label>
        <label className="field"><span>Alert level</span><select className="input" value={s.severity} disabled={!canEdit} onChange={e => setS(p => ({ ...p, severity: e.target.value as AccessSchedule['severity'] }))}>
          <option value="critical">Critical</option><option value="warning">Warning</option></select></label>
        <label className="field"><span>Time zone</span><input className="input" value={s.tz} disabled={!canEdit} onChange={e => setS(p => ({ ...p, tz: e.target.value }))} /></label>
      </div>
      {mixed && <div className="notice small"><Icon name="alert" size={14} />The doors in this room have different hours. Saving applies these to all of them.</div>}
      <div className="faint small">{describeSchedule(s)}{s.enabled && <> · right now the room is <strong>{nowInside ? 'accessible' : 'closed'}</strong></>}. Until after midnight works too (e.g. 22:00–06:00).</div>
      {canEdit && <div className="btn-row"><button className="btn sm primary" disabled={busy || !dirty} onClick={save}>{busy && <span className="spinner" />}Save access hours</button></div>}
    </div>
  );
}
