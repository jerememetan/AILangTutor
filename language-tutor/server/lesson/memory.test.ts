import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLearningFiles } from '../accounts/learningFiles.ts';
import { accountConfig, accountIdentity } from '../accounts/supabase.ts';
import { safeReturnPath } from '../../src/account/client.ts';

test('one Korean Markdown file survives reopening and stays isolated by account', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'verba-memory-'));
  try {
    const alice = randomUUID(), bob = randomUUID();
    const files = createLearningFiles(folder);
    assert.equal(await files.read(alice), '');
    await files.update(alice, async () => '# Korean\n\n## Practised\n- 안녕하세요, spoken independently.\n');
    const reopened = createLearningFiles(folder);
    assert.match(await reopened.read(alice), /안녕하세요/);
    assert.equal(await reopened.read(bob), '');
    assert.deepEqual(await readdir(join(folder, alice)), ['korean.md']);
    assert.match(await readFile(join(folder, alice, 'korean.md'), 'utf8'), /spoken independently/);
    await assert.rejects(files.read('../../someone-else'));
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('simultaneous notes merge into the latest file and failed edits preserve the previous record', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'verba-memory-'));
  try {
    const files = createLearningFiles(folder), user = randomUUID();
    await Promise.all(['greeting', 'name'].map((skill) => files.update(user, async (previous) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return previous + `\n- Practised ${skill}.`;
    })));
    assert.match(await files.read(user), /greeting[\s\S]*name/);
    await assert.rejects(files.update(user, async () => { throw new Error('model unavailable'); }));
    await assert.rejects(files.update(user, async () => 'a'.repeat(16001)));
    assert.match(await files.read(user), /greeting[\s\S]*name/);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('Google account identity is verified by Supabase, never an unverified token payload', async () => {
  assert.equal(accountConfig({}), null);
  const user = randomUUID();
  let calls = 0;
  const identity = accountIdentity({ url: 'https://project.supabase.co', publishableKey: 'public' }, async (url, init) => {
    calls++;
    assert.equal(String(url), 'https://project.supabase.co/auth/v1/user');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer token');
    return Response.json({ id: user });
  });
  assert.equal(await identity(new Request('https://verba.test')), null);
  assert.equal(calls, 0);
  assert.equal(await identity(new Request('https://verba.test', { headers: { Authorization: 'Bearer token' } })), user);
});

test('OAuth return paths stay inside Verba', () => {
  for (const path of ['https://evil.test', '//evil.test', '/\\evil.test', '/learning-other', null]) assert.equal(safeReturnPath(path), '/learning');
  assert.equal(safeReturnPath('/tutors/vita/level?level=basic'), '/tutors/vita/level?level=basic');
});
