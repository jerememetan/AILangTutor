import { createClient } from '@supabase/supabase-js';
import type { SupabaseClient } from '@supabase/supabase-js';

let client: Promise<SupabaseClient | null> | undefined;
export function getAccountClient() {
  return client ??= fetch('/api/account/config', { signal: AbortSignal.timeout(10_000) }).then(async (response) => {
    if (!response.ok) throw new Error('Account connection is unavailable. Try again shortly.');
    const config = await response.json();
    if (!config.enabled) return null;
    return createClient(config.url, config.publishableKey, {
      auth: { flowType: 'pkce', detectSessionInUrl: false, persistSession: true, autoRefreshToken: true },
    });
  }).catch((error) => { client = undefined; throw error; });
}

export function safeReturnPath(value: string | null) {
  return value && /^\/(?:learning(?:[?#]|$)|tutors\/)/.test(value) && !value.includes('\\') ? value : '/learning';
}

// Every lesson request, including streamed speech, carries the same signed-in identity.
export async function accountFetch(input: string, init?: RequestInit) {
  if (!input.startsWith('/api/')) return fetch(input, init);
  const supabase = await getAccountClient();
  if (!supabase) throw new Error('Google sign-in is not configured yet.');
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session) throw new Error('Sign in with Google to continue.');
  const headers = new Headers(init?.headers);
  headers.set('Authorization', `Bearer ${data.session.access_token}`);
  return fetch(input, { ...init, headers });
}

// React Strict Mode must not exchange a one-use OAuth code twice.
const exchanges = new Map<string, Promise<void>>();
export function exchangeGoogleCode(code: string) {
  let pending = exchanges.get(code);
  if (!pending) {
    pending = getAccountClient().then(async (supabase) => {
      if (!supabase) throw new Error('Google sign-in is not configured yet.');
      const { error } = await supabase.auth.exchangeCodeForSession(code);
      if (error) throw new Error('That sign-in link expired. Please sign in with Google again.');
    });
    exchanges.set(code, pending);
  }
  return pending;
}
