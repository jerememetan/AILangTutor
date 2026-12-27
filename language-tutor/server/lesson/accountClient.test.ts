import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { accountFetch, exchangeGoogleCode, getAccountClient } from '../../src/account/client.ts';

test('the real account client completes PKCE once, loads private notes, and loses access on sign-out', async (t) => {
  let origin = '', exchanges = 0;
  const user = { id: '00000000-0000-4000-8000-000000000001', email: 'learner@example.test', aud: 'authenticated',
    app_metadata: { provider: 'google' }, user_metadata: { given_name: 'Learner' }, created_at: new Date().toISOString() };
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const token = [Buffer.from('{"alg":"HS256"}').toString('base64url'), Buffer.from(JSON.stringify({ sub: user.id, exp: expires })).toString('base64url'), 'fixture'].join('.');
  const server = createServer((request, response) => {
    const url = new URL(request.url!, origin);
    const json = (body: unknown, status = 200) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(body)); };
    if (url.pathname === '/api/account/config') return json({ enabled: true, url: origin, publishableKey: 'fixture-public' });
    if (url.pathname === '/auth/v1/authorize') {
      assert.equal(url.searchParams.get('provider'), 'google');
      assert.ok(url.searchParams.get('code_challenge'));
      response.writeHead(302, { Location: url.searchParams.get('redirect_to') + '&code=one-use-code' }); response.end(); return;
    }
    if (url.pathname === '/auth/v1/token') {
      exchanges++;
      let body = '';
      request.on('data', (chunk) => { body += chunk; });
      request.on('end', () => {
        assert.ok(JSON.parse(body).code_verifier);
        json({ access_token: token, refresh_token: 'fixture-refresh', token_type: 'bearer', expires_in: 3600, expires_at: expires, user });
      });
      return;
    }
    if (url.pathname === '/auth/v1/logout') { response.writeHead(204); response.end(); return; }
    if (url.pathname === '/api/account/learning') {
      assert.equal(request.headers.authorization, 'Bearer ' + token);
      return json({ markdown: '# Korean\nPractise your name next.' });
    }
    return json({}, 404);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const nativeFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (input: string | URL | Request, init?: RequestInit) => nativeFetch(typeof input === 'string' ? new URL(input, origin) : input, init));
  const client = await getAccountClient();
  assert.ok(client);
  try {
    const result = await client.auth.signInWithOAuth({ provider: 'google', options: {
      skipBrowserRedirect: true, redirectTo: origin + '/auth/callback?next=%2Flearning',
    } });
    assert.equal(result.error, null);
    assert.ok(result.data.url);
    const redirect = await nativeFetch(result.data.url, { redirect: 'manual' });
    const code = new URL(redirect.headers.get('location')!).searchParams.get('code')!;
    await Promise.all([exchangeGoogleCode(code), exchangeGoogleCode(code)]);
    assert.equal(exchanges, 1);
    assert.equal((await client.auth.getSession()).data.session?.user.id, user.id);
    const notes = await accountFetch('/api/account/learning');
    assert.match((await notes.json()).markdown, /name next/);
    assert.equal((await client.auth.signOut({ scope: 'local' })).error, null);
    await assert.rejects(accountFetch('/api/account/learning'), /Sign in/);
  } finally {
    await client.auth.stopAutoRefresh();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
