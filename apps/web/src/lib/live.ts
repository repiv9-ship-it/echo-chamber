/**
 * The online version has no permanent server: it listens to the devices while this request is open (server: routes/live.ts).
 * Nothing happens when the server runs all the time.
 */
import { useEffect, useState } from 'react';
import { publicConfig, sb } from './supabase';

/** The server ends a request after 270 s; the next one starts earlier so listening does not stop in between. */
const RENEW_MS = 250_000, RETRY_MS = 5000;
/** A window nobody has looked at for this long stops keeping the server awake. */
const HIDDEN_MS = 15 * 60_000;
const DEAF_MS = 30_000;

/** Keeps the online server listening. True when it has not been possible for a while. */
export function useLive(): boolean {
  const [deaf, setDeaf] = useState(false);
  useEffect(() => {
    if (!publicConfig?.onDemand) return;
    const open = new Set<AbortController>();
    let stopped = false, next: number | undefined, hidden: number | undefined, heard = Date.now();

    const start = async () => {
      window.clearTimeout(next);
      if (stopped) return;
      const ctrl = new AbortController();
      open.add(ctrl);
      let renewed = false;
      next = window.setTimeout(() => { renewed = true; void start(); }, RENEW_MS);
      try {
        const token = (await sb().auth.getSession()).data.session?.access_token;
        const res = await fetch('/api/live', { headers: { Authorization: `Bearer ${token}` }, signal: ctrl.signal, cache: 'no-store' });
        if (!res.ok || !res.body) throw new Error(String(res.status));
        const reader = res.body.getReader();
        while (!(await reader.read()).done) heard = Date.now();
      } catch { /* tried again below */ }
      open.delete(ctrl);
      if (!renewed && !stopped) { window.clearTimeout(next); next = window.setTimeout(() => void start(), RETRY_MS); }
    };
    const stop = () => { stopped = true; window.clearTimeout(next); for (const c of open) c.abort(); open.clear(); };
    const look = () => {
      window.clearTimeout(hidden);
      if (document.hidden) hidden = window.setTimeout(stop, HIDDEN_MS);
      else if (stopped) { stopped = false; heard = Date.now(); void start(); }
    };
    const watch = window.setInterval(() => setDeaf(!stopped && Date.now() - heard > DEAF_MS), 5000);
    document.addEventListener('visibilitychange', look);
    void start();
    look();
    return () => { document.removeEventListener('visibilitychange', look); window.clearTimeout(hidden); window.clearInterval(watch); stop(); };
  }, []);
  return deaf;
}
