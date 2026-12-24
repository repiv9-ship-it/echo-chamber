import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export interface PublicConfig {
  supabaseUrl: string;
  supabasePublishableKey: string;
  /** embedded: built-in broker with device logins. hivemq: shared public broker, devices sign their messages. */
  mqtt: { mode: 'embedded' | 'hivemq'; host: string; port: number; tlsPort?: number; tls: boolean; plaintext: boolean; signed: boolean };
  /** The server only runs while the app is open (online version): see lib/live.ts. */
  onDemand?: boolean;
  ai: { configured: boolean; model: string | null };
}

let client: SupabaseClient | null = null;
export let publicConfig: PublicConfig | null = null;

/** Loads the public config from the API server (single .env) and creates the browser client (publishable key only). */
export async function initSupabase(): Promise<SupabaseClient> {
  const res = await fetch('/api/public-config');
  if (!res.ok) throw new Error(`The Echo API is not reachable (${res.status}). Start it with "npm run dev:server".`);
  publicConfig = await res.json();
  if (!publicConfig!.supabaseUrl || !publicConfig!.supabasePublishableKey) throw new Error('Supabase is not configured on the server.');
  client = createClient(publicConfig!.supabaseUrl, publicConfig!.supabasePublishableKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce' },
    realtime: { params: { eventsPerSecond: 20 } }
  });
  return client;
}

export function sb(): SupabaseClient {
  if (!client) throw new Error('Supabase not initialised');
  return client;
}

/** Unwraps a Supabase response, turning errors into readable exceptions. */
export function ok<T>(res: { data: T | null; error: { message: string; code?: string } | null }): T {
  if (res.error) {
    if (res.error.code === '42501') throw new Error('You do not have permission to do that.');
    if (res.error.code === '23505') throw new Error('That name or identifier is already in use.');
    throw new Error(res.error.message);
  }
  return res.data as T;
}
