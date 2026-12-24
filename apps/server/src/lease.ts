import { db, must, tableMissing } from './db.ts';
import type { LeaseStore } from './live.ts';

const ID = 'device-messages';
let warned = false;

export const supabaseLease: LeaseStore = {
  async take(holder, untilMs, nowMs) {
    const cur = await db().from('server_lease').select('holder, expires_at').eq('id', ID).maybeSingle();
    if (tableMissing(cur.error)) { // database update 20261224120000 not applied: behave like the only server
      if (!warned) { warned = true; console.warn('[echo] Run supabase/migrations/20261224120000_message_lease.sql before running two servers on one database.'); }
      return { freeSince: nowMs };
    }
    const row = must<{ holder: string | null; expires_at: string } | null>(cur, 'lease');
    if (!row) throw new Error('server_lease has no row; run the database update again');
    const mine = row.holder === holder;
    // The condition is checked again by the database, so two servers asking at once cannot both get it.
    const q = db().from('server_lease').update({ holder, expires_at: new Date(untilMs).toISOString() }).eq('id', ID);
    const got = must<unknown[]>(await (mine ? q.eq('holder', holder) : q.lt('expires_at', new Date(nowMs).toISOString())).select('id'), 'lease');
    return got.length ? { freeSince: mine ? nowMs : Date.parse(row.expires_at) } : null;
  },
  async release(holder, nowMs) {
    const r = await db().from('server_lease').update({ holder: null, expires_at: new Date(nowMs).toISOString() }).eq('id', ID).eq('holder', holder);
    if (r.error && !tableMissing(r.error)) throw new Error(r.error.message);
  }
};
