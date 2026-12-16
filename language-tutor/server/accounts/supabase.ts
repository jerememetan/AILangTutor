export type AccountConfig = { url: string; publishableKey: string };

export function accountConfig(env: NodeJS.ProcessEnv): AccountConfig | null {
  const url = env.SUPABASE_URL?.replace(/\/$/, '');
  const publishableKey = env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !publishableKey) return null;
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname))) {
    throw new Error('Supabase must use HTTPS.');
  }
  return { url, publishableKey };
}

export function accountIdentity(config: AccountConfig, fetcher = fetch) {
  return async (request: Request): Promise<string | null> => {
    const authorization = request.headers.get('authorization');
    if (!authorization?.startsWith('Bearer ') || authorization.length > 10_000) return null;
    const response = await fetcher(`${config.url}/auth/v1/user`, {
      headers: { apikey: config.publishableKey, Authorization: authorization }, signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 401 || response.status === 403) return null;
    if (!response.ok) throw new Error('Sign-in verification is unavailable.');
    const user = await response.json();
    return typeof user.id === 'string' && /^[a-f0-9-]{36}$/i.test(user.id) ? user.id : null;
  };
}
