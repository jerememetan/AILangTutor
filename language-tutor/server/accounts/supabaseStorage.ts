import type { LearningFiles } from './learningFiles.ts';
import type { AccountConfig } from './supabase.ts';

export const learningBucket = 'verba-learning';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const maxCharacters = 16_000;

export function supabaseSecret(env: NodeJS.ProcessEnv) {
  const key = env.SUPABASE_SECRET_KEY?.trim();
  if (!key?.startsWith('sb_secret_')) throw new Error('Configure a server-only SUPABASE_SECRET_KEY.');
  return key;
}

export function supabaseAdminFetch(config: AccountConfig, secret: string, fetcher = fetch) {
  return (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    // Modern secret keys go in the apikey header; never forward the caller's JWT.
    headers.set('apikey', secret);
    return fetcher(`${config.url}${path}`, { ...init, headers, cache: 'no-store',
      signal: AbortSignal.any([AbortSignal.timeout(12_000), ...(init.signal ? [init.signal] : [])]) });
  };
}

export function createSupabaseLearningFiles(config: AccountConfig, secret: string, fetcher = fetch): LearningFiles & {
  importMissing(userId: string, markdown: string): Promise<'copied' | 'exists'>;
} {
  const request = supabaseAdminFetch(config, secret, fetcher);
  const queues = new Map<string, Promise<string>>();
  const base = '/storage/v1';
  function path(userId: string) {
    if (!uuid.test(userId)) throw new Error('Invalid learner identity.');
    return `${base}/object/${learningBucket}/${userId}/korean.md`;
  }
  function validate(markdown: string) {
    if (typeof markdown !== 'string' || !markdown.trim() || markdown.length > maxCharacters) {
      throw new Error('Learning notes must contain 1-16000 characters.');
    }
  }
  async function ensurePrivateBucket() {
    const response = await request(`${base}/bucket/${learningBucket}`);
    if (!response.ok) throw new Error(`Learning bucket unavailable (${response.status}).`);
    const bucket = await response.json();
    if (bucket.public !== false) throw new Error('Learning bucket must be private.');
  }
  async function readObject(userId: string) {
    const objectPath = path(userId);
    const response = await request(objectPath);
    if (!response.ok) {
      const detail = await response.json().catch(() => null);
      // Only an explicitly absent object is an empty notebook, not a permission/bucket error.
      if (detail?.code === 'NoSuchKey' || ((response.status === 404 || response.status === 400) &&
        (detail?.message === 'Object not found' || detail?.error === 'Object not found'))) return '';
      throw new Error(`Learning notebook read failed (${response.status}).`);
    }
    const markdown = await response.text();
    if (markdown.length > maxCharacters) throw new Error('Learning notes exceed the 16000 character limit.');
    return markdown;
  }
  async function write(userId: string, markdown: string, upsert: boolean) {
    validate(markdown);
    const response = await request(path(userId), {
      method: 'POST', headers: { 'Content-Type': 'text/markdown', 'x-upsert': String(upsert), 'Cache-Control': 'max-age=0' },
      body: markdown,
    });
    if (!response.ok) throw new Error(`Learning notebook write failed (${response.status}).`);
    await response.body?.cancel();
  }
  async function read(userId: string) {
    path(userId);
    await ensurePrivateBucket();
    return readObject(userId);
  }
  return {
    read,
    async update(userId, edit) {
      path(userId);
      const previous = queues.get(userId);
      const work = (previous ?? Promise.resolve('')).catch(() => '').then(async () => {
        const current = await read(userId);
        const next = await edit(current);
        validate(next);
        if (next !== current) await write(userId, next, true);
        return next;
      });
      queues.set(userId, work);
      try { return await work; }
      finally { if (queues.get(userId) === work) queues.delete(userId); }
    },
    async importMissing(userId, markdown) {
      validate(markdown);
      const current = await read(userId);
      if (current === markdown) return 'exists';
      if (current) throw new Error('Cloud notebook already exists and differs; refusing to overwrite it.');
      await write(userId, markdown, false);
      return 'copied';
    },
  };
}
