import { createContext, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { User } from '@supabase/supabase-js';
import { Link, useLocation, useNavigate } from 'react-router';
import { exchangeGoogleCode, getAccountClient, safeReturnPath } from './client';
import './account.css';

type Account = { user: User | null; loading: boolean; enabled: boolean; error: string;
  signIn: (next?: string) => Promise<void>; signOut: () => Promise<void>; retry: () => void };
const Context = createContext<Account | null>(null);
export const useAccount = () => {
  const value = useContext(Context);
  if (!value) throw new Error('AccountProvider is required.');
  return value;
};

export function AccountProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [enabled, setEnabled] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | undefined;
    setLoading(true);
    setError('');
    void getAccountClient().then(async (supabase) => {
      if (!active) return;
      setEnabled(Boolean(supabase));
      if (!supabase) return;
      const subscription = supabase.auth.onAuthStateChange((_event, session) => {
        if (active) setUser(session?.user ?? null);
      });
      unsubscribe = () => subscription.data.subscription.unsubscribe();
      const { data, error } = await supabase.auth.getSession();
      if (error) throw error;
      if (active) setUser(data.session?.user ?? null);
    }).catch(() => { if (active) setError('Couldn’t connect to your account. Try again.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; unsubscribe?.(); };
  }, [attempt]);

  async function signIn(next = '/learning') {
    setError('');
    try {
      const supabase = await getAccountClient();
      if (!supabase) throw new Error('Google sign-in is not configured yet.');
      const redirectTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent(safeReturnPath(next))}`;
      const { error } = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo } });
      if (error) throw new Error('Google sign-in could not start. Please try again.');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Sign-in could not start.'); }
  }
  async function signOut() {
    setError('');
    try {
      const supabase = await getAccountClient();
      if (supabase) {
        const { error } = await supabase.auth.signOut({ scope: 'local' });
        if (error) { setError('Sign-out could not finish. Please try again.'); return; }
      }
      setUser(null);
    } catch { setError('Sign-out could not finish. Please try again.'); }
  }
  return <Context.Provider value={{ user, loading, enabled, error, signIn, signOut, retry: () => setAttempt((value) => value + 1) }}>{children}</Context.Provider>;
}

export function SignInPanel() {
  const account = useAccount();
  const location = useLocation();
  return <section className="account-page account-welcome">
    <span className="account-eyebrow">YOUR KOREAN, ONE CONVERSATION AT A TIME</span>
    <h1>Pick up where<br />you left off.</h1>
    <p>Sign in so Jiwon can remember your lessons, the phrases you’ve practised, and what to work on next.</p>
    <button className="account-google" disabled={account.loading || !account.enabled} onClick={() => void account.signIn(location.pathname + location.search)}>
      <span className="account-google-mark" aria-hidden="true">G</span>Continue with Google
    </button>
    {!account.loading && !account.enabled && !account.error && <p className="account-notice" role="status">Account setup is still in progress. Sign-in will be available once it’s connected.</p>}
    {account.error && <p className="account-notice" role="alert">{account.error} <button className="account-text-button" onClick={account.retry}>Retry connection</button></p>}
    <small>Your lesson progress stays with your account.</small>
    <Link className="account-back" to="/">Browse the tutors</Link>
  </section>;
}

export function RequireAccount({ children }: { children: ReactNode }) {
  const account = useAccount();
  if (account.loading) return <p className="account-page" role="status">Opening your learning space…</p>;
  if (!account.user) return <SignInPanel />;
  return <div key={account.user.id}>{children}</div>;
}

export function GoogleCallback() {
  const navigate = useNavigate();
  const location = useLocation();
  const account = useAccount();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    const search = new URLSearchParams(location.search);
    const code = search.get('code');
    if (!code || search.has('error')) { setError('Sign-in wasn’t completed. You can try again.'); return; }
    void exchangeGoogleCode(code).then(() => {
      if (active) navigate(safeReturnPath(search.get('next')), { replace: true });
    }).catch((reason) => { if (active) setError(reason.message); });
    return () => { active = false; };
  }, [location.search, navigate]);
  return <section className="account-page account-welcome"><h1>{error ? 'Let’s try that again.' : 'Welcome to Verba.'}</h1>
    <p role={error ? 'alert' : 'status'}>{error || 'Finishing your Google sign-in…'}</p>
    {error && <button className="account-google" onClick={() => void account.signIn()}>Sign in with Google</button>}
    {account.error && <p role="alert">{account.error}</p>}
  </section>;
}
