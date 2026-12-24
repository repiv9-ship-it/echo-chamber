import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { config } from './config.ts';

/** Service-role client. Bypasses RLS: every query MUST be explicitly scoped by org_id / device_id. */
let admin: SupabaseClient | null = null;
export function db(): SupabaseClient {
  admin ??= createClient(config.supabaseUrl, config.supabaseServiceKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
  return admin;
}

/** Throws on a Supabase error so callers never mistake a failure for an empty result. */
// Untyped (no generated DB types): callers validate shape where it matters.
export function must<T = any>(res: { data: unknown; error: { message: string; code?: string } | null }, what: string): T {
  if (res.error) {
    const e = new Error(`${what}: ${res.error.message}`) as Error & { code?: string };
    e.code = res.error.code;
    throw e;
  }
  return res.data as T;
}

/** A table or column from a newer migration does not exist yet. */
export const tableMissing = (e: { code?: string } | null | undefined) => Boolean(e && ['PGRST205', 'PGRST204', '42P01', '42703'].includes(e.code ?? ''));
