import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createSupabaseLearningFiles, supabaseSecret } from '../accounts/supabaseStorage.ts';

function fixture() {
  const objects = new Map<string, string>();
  let publicBucket = false, bucketStatus = 200, readStatus = 200, writes = 0;
  const storage = () => createSupabaseLearningFiles({ url: 'https://project.supabase.co', publishableKey: 'public' }, 'sb_secret_test', async (url, init) => {
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('apikey'), 'sb_secret_test');
    assert.equal(headers.get('authorization'), null);
    const path = new URL(String(url)).pathname;
    if (path === '/storage/v1/bucket/verba-learning') return Response.json({ public: publicBucket }, { status: bucketStatus });
    assert.match(path, /^\/storage\/v1\/object\/verba-learning\/[a-f0-9-]{36}\/korean\.md$/);
    if (init?.method === 'POST') {
      writes++;
      assert.equal(headers.get('Content-Type'), 'text/markdown');
      if (headers.get('x-upsert') === 'false' && objects.has(path)) return Response.json({ code: 'KeyAlreadyExists' }, { status: 409 });
      objects.set(path, String(init.body));
      return Response.json({ Key: path });
    }
    if (readStatus !== 200) return Response.json({ code: 'AccessDenied' }, { status: readStatus });
    return objects.has(path) ? new Response(objects.get(path)) : Response.json({ code: 'NoSuchKey' }, { status: 404 });
  });
  return { storage, setPublic: () => { publicBucket = true; }, setBucketStatus: (status: number) => { bucketStatus = status; },
    setReadStatus: (status: number) => { readStatus = status; }, writes: () => writes };
}

test('cloud notebooks persist across storage instances and are isolated by verified user', async () => {
  const { storage } = fixture();
  const alice = randomUUID(), bob = randomUUID();
  assert.equal(await storage().read(alice), '');
  await storage().update(alice, async () => '# Korean\n- Practised \uAC00.');
  assert.equal(await storage().read(alice), '# Korean\n- Practised \uAC00.');
  assert.equal(await storage().read(bob), '');
  await assert.rejects(storage().read('../another-user'));
  assert.throws(() => supabaseSecret({ SUPABASE_SECRET_KEY: 'sb_publishable_wrong' }));
});

test('cloud notebook failures and public buckets never look like empty learning records', async () => {
  const f = fixture(), id = randomUUID();
  await f.storage().update(id, async () => 'Existing');
  f.setReadStatus(403);
  await assert.rejects(f.storage().update(id, async () => 'Overwritten'), /read failed/);
  f.setReadStatus(200);
  assert.equal(await f.storage().read(id), 'Existing');
  f.setBucketStatus(404);
  await assert.rejects(f.storage().read(id), /bucket unavailable/);
  f.setBucketStatus(200); f.setPublic();
  await assert.rejects(f.storage().read(id), /must be private/);
  assert.equal(f.writes(), 1);
});

test('migration never overwrites a different existing cloud notebook', async () => {
  const { storage, writes } = fixture(), id = randomUUID();
  assert.equal(await storage().importMissing(id, 'Local original'), 'copied');
  assert.equal(await storage().importMissing(id, 'Local original'), 'exists');
  await assert.rejects(storage().importMissing(id, 'Different local note'), /refusing to overwrite/);
  assert.equal(await storage().read(id), 'Local original');
  assert.equal(writes(), 1);
});
