import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { presenceAt } from '@echo/shared';
import { Icon } from './icons';
import { toastError } from './ui';
import { ok, sb } from '../lib/supabase';
import { useWorkspace } from '../lib/workspace';
import { localTimes } from '../lib/format';
import { fmtTime, useBadgeLog } from '../lib/access-log';
import type { Incident } from '../lib/types';

/** Two soft notes, once. */
function chime(ctx: AudioContext | null) {
  if (!ctx || ctx.state !== 'running') return;
  for (const [t, f] of [[0, 587.3], [0.16, 880]] as const) {
    const o = ctx.createOscillator(), g = ctx.createGain(), at = ctx.currentTime + t;
    o.type = 'sine'; o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(0.09, at + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.7);
    o.connect(g).connect(ctx.destination);
    o.start(at); o.stop(at + 0.75);
  }
}

const SHOWN = 3;

/**
 * Critical incidents while the app is open: a card in the corner (top of the screen on a phone) with one soft chime.
 * It never blocks the page, and stays until the alerts are acknowledged, hidden or over.
 * (With the app closed, the phone push notification takes over.)
 */
export function CriticalAlarm() {
  const ws = useWorkspace();
  const nav = useNavigate();
  const [queue, setQueue] = useState<Incident[]>([]);
  const [busy, setBusy] = useState(false);
  const audio = useRef<AudioContext | null>(null);
  const sound = useRef(true), lastChime = useRef(0);
  sound.current = ws.profile?.preferences?.notifySound !== false;

  useEffect(() => {
    const onCritical = (e: Event) => {
      const inc = (e as CustomEvent<Incident>).detail;
      setQueue(q => [inc, ...q.filter(x => x.id !== inc.id)]);
      if (Date.now() - lastChime.current < 10_000) return;            // several alerts at once make one sound
      lastChime.current = Date.now();
      if (sound.current) { chime(audio.current); navigator.vibrate?.(120); }
    };
    window.addEventListener('echo:critical', onCritical);
    // Browsers only allow sound after the user has interacted with the page: prepare the audio on the first tap.
    const unlock = () => { audio.current ??= new AudioContext(); void audio.current.resume(); };
    window.addEventListener('pointerdown', unlock, { once: true });
    return () => { window.removeEventListener('echo:critical', onCritical); window.removeEventListener('pointerdown', unlock); };
  }, []);

  // Drop alerts that were resolved, cleared or acknowledged elsewhere meanwhile.
  useEffect(() => { setQueue(q => q.filter(i => ws.incidents.some(x => x.id === i.id && x.severity === 'critical' && x.status === 'open'))); }, [ws.incidents]);

  if (!queue.length) return null;
  const many = queue.length > 1, first = queue[0];
  const where = (i: Incident) => [ws.rooms.find(r => r.id === i.room_id)?.name, ws.devices.find(d => d.id === i.device_id)?.name].filter(Boolean).join(' · ');
  const open = (id?: string) => { setQueue([]); nav(id ? `/incidents?id=${id}` : '/incidents'); };

  const acknowledge = async () => {
    setBusy(true);
    const ids = queue.map(i => i.id);
    try {
      ok(await sb().from('incidents').update({ status: 'acknowledged' }).in('id', ids).eq('status', 'open').select('id'));
      setQueue(q => q.filter(i => !ids.includes(i.id)));
      await ws.reload(['incidents']);
    } catch (e) { toastError(e); } finally { setBusy(false); }
  };

  return (
    <section className="crit-card" role="alert" aria-label="Critical alerts">
      <header>
        <span className="crit-dot" />
        <span>{many ? `${queue.length} critical alerts` : 'Critical alert'}</span>
        <button className="crit-x" onClick={() => setQueue([])} aria-label="Hide" title="Hide. It stays in Alerts & Incidents."><Icon name="close" size={16} /></button>
      </header>
      {queue.slice(0, SHOWN).map(i => (
        <button key={i.id} className="crit-row" onClick={() => open(i.id)}>
          <strong>{i.title}</strong>
          <span>{where(i)}{i.opened_at ? ` · ${fmtTime(i.opened_at)}` : ''}</span>
          {!many && i.detail && <span>{localTimes(i.detail)}</span>}
        </button>
      ))}
      {queue.length > SHOWN && <button className="crit-more" onClick={() => open()}>and {queue.length - SHOWN} more</button>}
      {!many && first.room_id && <AlarmPeople roomId={first.room_id} />}
      <footer>
        <button className="btn sm" onClick={() => open(many ? undefined : first.id)}>View</button>
        {ws.canEdit && <button className="btn sm primary" disabled={busy} onClick={acknowledge}>{busy && <span className="spinner" />}{many ? 'Acknowledge all' : 'Acknowledge'}</button>}
      </footer>
    </section>
  );
}

function AlarmPeople({ roomId }: { roomId: string }) {
  const log = useBadgeLog({ roomId, limit: 200 });
  if (!log.data) return null;
  const p = presenceAt(log.data, roomId);
  const who = p.inside[0] ?? p.lastEntry;
  if (!who) return null;
  return <div className="crit-who"><Icon name="badge" size={15} />{p.inside.length ? 'Inside now' : 'Last in'}: <strong>{who.person}</strong> ({fmtTime(who.at)})</div>;
}
