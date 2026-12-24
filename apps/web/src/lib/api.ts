import { sb } from './supabase';

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message); }
}

/** Calls the Echo API with the current Supabase access token. */
export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown; form?: FormData } = {}): Promise<T> {
  const { data } = await sb().auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new ApiError(401, 'Your session has expired. Sign in again.', 'unauthenticated');
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method ?? (init.body || init.form ? 'POST' : 'GET'),
      headers: { Authorization: `Bearer ${token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
      body: init.form ?? (init.body ? JSON.stringify(init.body) : undefined)
    });
  } catch {
    throw new ApiError(0, 'Cannot reach the Echo API server. Check that it is running.');
  }
  if (res.status === 204) return undefined as T;
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) void sb().auth.refreshSession();
    throw new ApiError(res.status, json.error ?? (res.status === 502 || res.status === 504
      ? 'The connection to the Echo server was interrupted (the tunnel or proxy gave up). Try again in a moment.'
      : `Request failed (${res.status})`), json.code);
  }
  return json as T;
}
